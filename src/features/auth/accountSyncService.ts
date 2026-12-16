import { useCardsStore } from '../../core/db/cardsStorage.ts';
import {
  useSystemStore,
  type ConversationEntry,
} from '../../core/store/systemStatus.ts';
import type { LogoutSyncChoice } from '../cards/cardStore.ts';
import {
  createApiSyncClient,
  mapDtoToFontLevel,
  mapFontLevelToDto,
  type ApiSyncClient,
  type BackendHistoryItem,
} from '../sync/cloudSyncClient.ts';
import {
  getCloudAuthConfig,
  isCloudAuthConfigured,
  isGoogleOAuthConfigured,
  type CloudAuthConfig,
} from './authConfig.ts';
import {
  createFirebaseAuthClient,
  FirebaseAuthError,
  type FirebaseAuthClient,
  type FirebaseAuthSession,
} from './firebaseAuthClient.ts';
import {
  clearSecureSession,
  loadSecureSession,
  saveSecureSession,
  signInWithNativeGoogle,
  signOutNativeGoogle,
} from './nativeGoogleAuth.ts';

let activeSession: FirebaseAuthSession | null = null;
let hasBootstrapped = false;

export interface AccountSyncDependencies {
  config?: CloudAuthConfig;
  authClient?: FirebaseAuthClient;
  apiClient?: ApiSyncClient;
  saveSession?: (json: string) => Promise<void>;
  loadSession?: () => Promise<string | null>;
  clearSession?: () => Promise<void>;
  googleSignIn?: (webClientId: string) => Promise<{ idToken: string; email?: string; displayName?: string }>;
  googleSignOut?: () => Promise<void>;
}

function resolveAuthClient(deps?: AccountSyncDependencies): FirebaseAuthClient {
  if (deps?.authClient) return deps.authClient;
  const cfg = deps?.config ?? getCloudAuthConfig();
  if (!cfg.firebaseApiKey) {
    throw new FirebaseAuthError(
      'NOT_CONFIGURED',
      'Chưa cấu hình khóa xác thực Firebase cho bản dựng này.'
    );
  }
  return createFirebaseAuthClient({ apiKey: cfg.firebaseApiKey });
}

async function getValidIdToken(deps?: AccountSyncDependencies): Promise<string | null> {
  if (!activeSession) return null;
  if (Date.now() < activeSession.expiresAtMs && activeSession.idToken) {
    return activeSession.idToken;
  }
  if (!activeSession.refreshToken) return null;
  const authClient = resolveAuthClient(deps);
  const refreshed = await authClient.refreshIdToken(activeSession.refreshToken);
  activeSession = {
    ...activeSession,
    idToken: refreshed.idToken,
    refreshToken: refreshed.refreshToken,
    expiresAtMs: refreshed.expiresAtMs,
  };
  const saver = deps?.saveSession ?? saveSecureSession;
  await saver(JSON.stringify(activeSession));
  return activeSession.idToken;
}

function resolveApiClient(deps?: AccountSyncDependencies): ApiSyncClient {
  if (deps?.apiClient) return deps.apiClient;
  const cfg = deps?.config ?? getCloudAuthConfig();
  if (!cfg.apiBaseUrl) {
    throw new Error('Chưa cấu hình địa chỉ máy chủ đồng bộ.');
  }
  return createApiSyncClient({
    baseUrl: cfg.apiBaseUrl,
    getIdToken: () => getValidIdToken(deps),
  });
}

function applySessionToStore(
  session: FirebaseAuthSession,
  syncStatus: 'synced' | 'pending' | 'offline' = 'pending'
): void {
  const sys = useSystemStore.getState();
  if (!sys.accountEnabled) {
    sys.setAccountEnabled(true);
  }
  if (session.provider === 'google') {
    sys.loginWithGoogle(session.email, session.displayName);
  } else {
    sys.loginWithEmail(session.email, session.displayName);
  }
  useSystemStore.getState().setUserAccountSyncStatus(syncStatus);
  useCardsStore.getState().setCloudSyncEnabled(true);
}

function toBackendHistoryItems(entries: readonly ConversationEntry[]): BackendHistoryItem[] {
  return entries
    .filter((e) => e.text.trim().length > 0)
    .slice(-200)
    .map((e) => ({
      id: e.id,
      speaker: e.speaker,
      text: e.text.trim().slice(0, 500),
      createdAt: new Date(e.tMs).toISOString(),
    }));
}

function fromBackendHistoryItems(items: readonly BackendHistoryItem[]): ConversationEntry[] {
  return items.map((item) => {
    const parsedMs = Date.parse(item.createdAt);
    return {
      id: item.id,
      speaker: item.speaker === 'other' ? 'other' : 'me',
      text: item.text,
      tMs: Number.isFinite(parsedMs) ? parsedMs : Date.now(),
    };
  });
}

export function getActiveAuthSession(): FirebaseAuthSession | null {
  return activeSession;
}

export function resetAuthSessionForTests(): void {
  activeSession = null;
  hasBootstrapped = false;
}

export async function bootstrapCloudAuth(deps?: AccountSyncDependencies): Promise<void> {
  if (hasBootstrapped && !deps) return;
  hasBootstrapped = true;

  const cfg = deps?.config ?? getCloudAuthConfig();
  if (!isCloudAuthConfigured(cfg)) {
    return;
  }

  useSystemStore.getState().setAccountEnabled(true);

  const loader = deps?.loadSession ?? loadSecureSession;
  try {
    const raw = await loader();
    if (!raw) return;
    const parsed = JSON.parse(raw) as FirebaseAuthSession;
    if (!parsed?.refreshToken || !parsed?.uid) return;
    activeSession = parsed;
    applySessionToStore(parsed, 'pending');

    // Silently refresh token & pull latest data when online; stay usable offline if unreachable.
    await syncAccountDataNow({ includeExistingLocalCards: false }, deps);
  } catch {
    if (activeSession) {
      useSystemStore.getState().setUserAccountSyncStatus('pending');
    }
  }
}

export async function syncAccountDataNow(
  options: { includeExistingLocalCards?: boolean; pullSettingsFirst?: boolean } = {},
  deps?: AccountSyncDependencies
): Promise<void> {
  if (!activeSession) {
    throw new Error('Bạn đang dùng chế độ Khách. Hãy đăng nhập để đồng bộ.');
  }

  const api = resolveApiClient(deps);
  const sysBefore = useSystemStore.getState();

  try {
    // 1. Register/refresh profile metadata in PostgreSQL users table
    const profile = await api.getMe();
    if (profile.displayName || profile.email) {
      activeSession = {
        ...activeSession,
        email: profile.email || activeSession.email,
        displayName: profile.displayName || activeSession.displayName,
      };
      const saver = deps?.saveSession ?? saveSecureSession;
      await saver(JSON.stringify(activeSession));
      applySessionToStore(activeSession, 'pending');
    }

    // 2. Sync personal cards (push local guest/outbox cards -> pull remote pages)
    await useCardsStore.getState().syncCardsWithServer(api, {
      includeExistingLocalCards: options.includeExistingLocalCards ?? false,
    });

    // 3. Sync settings + SOS emergency info
    if (options.pullSettingsFirst) {
      try {
        const remoteSettings = await api.getSettings();
        const currentSys = useSystemStore.getState();
        const mergedEmergency =
          currentSys.emergencyInfo.trim().length > 0
            ? currentSys.emergencyInfo
            : (remoteSettings.emergencyInfo ?? '');
        const mergedSyncHistory =
          currentSys.syncHistoryEnabled || Boolean(remoteSettings.syncHistoryEnabled);

        useSystemStore.getState().applyPersistedSettings({
          fontLevel: mapDtoToFontLevel(remoteSettings.fontLevel),
          highContrast: remoteSettings.highContrast,
          speechRate: remoteSettings.speechRate,
          dominantHand: remoteSettings.dominantHand,
          voiceGender: remoteSettings.voiceGender ?? currentSys.voiceGender,
          emergencyInfo: mergedEmergency,
          syncHistoryEnabled: mergedSyncHistory,
        });
      } catch {
        // Proceed to push local settings if remote fetch fails or is empty
      }
    }

    const sysNow = useSystemStore.getState();
    await api.putSettings({
      fontLevel: mapFontLevelToDto(sysNow.fontLevel),
      highContrast: sysNow.highContrast,
      speechRate: sysNow.speechRate,
      dominantHand: sysNow.dominantHand,
      voiceGender: sysNow.voiceGender,
      emergencyInfo: sysNow.emergencyInfo,
      syncHistoryEnabled: sysNow.syncHistoryEnabled,
    });

    // 4. Sync conversation history ONLY when user opted in (privacy-first)
    if (sysNow.syncHistoryEnabled) {
      const localItems = toBackendHistoryItems(sysNow.history);
      const synced = await api.syncHistory(localItems);
      await useCardsStore
        .getState()
        .persistMergedHistory(fromBackendHistoryItems(synced.items));
    }

    useSystemStore.getState().setUserAccountSyncStatus('synced');
  } catch (err) {
    if (sysBefore.userAccount.isLoggedIn) {
      useSystemStore.getState().setUserAccountSyncStatus('pending');
    }
    throw err;
  }
}

export async function signUpWithEmailAccount(
  input: { email: string; password: string; displayName?: string },
  deps?: AccountSyncDependencies
): Promise<FirebaseAuthSession> {
  const email = input.email.trim();
  if (!email || !email.includes('@')) {
    throw new FirebaseAuthError('INVALID_EMAIL', 'Vui lòng nhập địa chỉ email hợp lệ.');
  }
  if (input.password.length < 6) {
    throw new FirebaseAuthError('WEAK_PASSWORD', 'Mật khẩu cần ít nhất 6 ký tự.');
  }

  const authClient = resolveAuthClient(deps);
  const session = await authClient.signUpWithEmail(email, input.password, input.displayName);
  activeSession = session;
  const saver = deps?.saveSession ?? saveSecureSession;
  await saver(JSON.stringify(session));
  applySessionToStore(session, 'pending');

  await syncAccountDataNow(
    { includeExistingLocalCards: true, pullSettingsFirst: false },
    deps
  );
  return session;
}

export async function signInWithEmailAccount(
  input: { email: string; password: string },
  deps?: AccountSyncDependencies
): Promise<FirebaseAuthSession> {
  const email = input.email.trim();
  if (!email || !email.includes('@')) {
    throw new FirebaseAuthError('INVALID_EMAIL', 'Vui lòng nhập địa chỉ email hợp lệ.');
  }
  if (!input.password) {
    throw new FirebaseAuthError('INVALID_PASSWORD', 'Vui lòng nhập mật khẩu.');
  }

  const authClient = resolveAuthClient(deps);
  const session = await authClient.signInWithEmail(email, input.password);
  activeSession = session;
  const saver = deps?.saveSession ?? saveSecureSession;
  await saver(JSON.stringify(session));
  applySessionToStore(session, 'pending');

  await syncAccountDataNow(
    { includeExistingLocalCards: true, pullSettingsFirst: true },
    deps
  );
  return session;
}

export async function signInWithGoogleAccount(
  deps?: AccountSyncDependencies
): Promise<FirebaseAuthSession> {
  const cfg = deps?.config ?? getCloudAuthConfig();
  if (!isGoogleOAuthConfigured(cfg)) {
    throw new FirebaseAuthError(
      'GOOGLE_NOT_CONFIGURED',
      'Chưa cấu hình Google Web Client ID để đăng nhập bằng Google.'
    );
  }

  const googleSignIn = deps?.googleSignIn ?? signInWithNativeGoogle;
  const nativeCred = await googleSignIn(cfg.googleWebClientId);

  const authClient = resolveAuthClient(deps);
  const session = await authClient.signInWithGoogleIdToken(nativeCred.idToken);
  const enriched: FirebaseAuthSession = {
    ...session,
    email: session.email || nativeCred.email || '',
    displayName: session.displayName || nativeCred.displayName,
  };
  activeSession = enriched;
  const saver = deps?.saveSession ?? saveSecureSession;
  await saver(JSON.stringify(enriched));
  applySessionToStore(enriched, 'pending');

  await syncAccountDataNow(
    { includeExistingLocalCards: true, pullSettingsFirst: true },
    deps
  );
  return enriched;
}

export async function sendResetPasswordEmail(
  email: string,
  deps?: AccountSyncDependencies
): Promise<void> {
  const cleanEmail = email.trim();
  if (!cleanEmail || !cleanEmail.includes('@')) {
    throw new FirebaseAuthError('INVALID_EMAIL', 'Vui lòng nhập địa chỉ email cần khôi phục.');
  }
  const authClient = resolveAuthClient(deps);
  await authClient.sendPasswordResetEmail(cleanEmail);
}

export async function logoutAccount(
  choice: LogoutSyncChoice,
  deps?: AccountSyncDependencies
): Promise<void> {
  const transport =
    choice === 'sync_then_logout' && activeSession ? resolveApiClient(deps) : undefined;
  await useCardsStore.getState().applyLogoutSyncChoice(choice, transport);

  const wasGoogle = activeSession?.provider === 'google';
  activeSession = null;
  const clearer = deps?.clearSession ?? clearSecureSession;
  await clearer();
  if (wasGoogle) {
    const googleSignOut = deps?.googleSignOut ?? signOutNativeGoogle;
    await googleSignOut();
  }
  useSystemStore.getState().logoutUser();
}

export async function deleteAccountPermanently(
  deps?: AccountSyncDependencies
): Promise<void> {
  if (!activeSession) {
    throw new Error('Không có tài khoản nào đang đăng nhập.');
  }
  const token = await getValidIdToken(deps);
  if (!token) {
    throw new FirebaseAuthError('TOKEN_EXPIRED', 'Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.');
  }

  const api = resolveApiClient(deps);
  await api.deleteMe();

  const authClient = resolveAuthClient(deps);
  await authClient.deleteAccount(token);

  const wasGoogle = activeSession.provider === 'google';
  activeSession = null;
  const clearer = deps?.clearSession ?? clearSecureSession;
  await clearer();
  if (wasGoogle) {
    const googleSignOut = deps?.googleSignOut ?? signOutNativeGoogle;
    await googleSignOut();
  }
  await useCardsStore.getState().applyLogoutSyncChoice('keep_local');
  useSystemStore.getState().logoutUser();
}
