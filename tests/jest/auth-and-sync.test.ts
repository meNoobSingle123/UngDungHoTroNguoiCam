import {
  bootstrapCloudAuth,
  deleteAccountPermanently,
  logoutAccount,
  resetAuthSessionForTests,
  signInWithGoogleAccount,
  signUpWithEmailAccount,
  syncAccountDataNow,
} from '../../src/features/auth/accountSyncService.ts';
import { useCardsStore } from '../../src/core/db/cardsStorage.ts';
import { useSystemStore } from '../../src/core/store/systemStatus.ts';
import type { ApiSyncClient } from '../../src/features/sync/cloudSyncClient.ts';

describe('AccountSyncService: Guest migration, Google OAuth, opt-in History sync, Logout & Delete', () => {
  afterEach(() => {
    useSystemStore.getState().setAccountEnabled(false);
    resetAuthSessionForTests();
  });

  test('migrates Guest cards on sign-up, respects opt-in history privacy, syncs Google OAuth, and cleans up on logout/delete', async () => {
    resetAuthSessionForTests();
    let storedSecureSession: string | null = null;
    let pushedOpsCount = 0;
    let historySyncedCount = 0;
    let deletedMeCalled = false;
    let deletedFirebaseCalled = false;
    let savedSettingsEmergency = '';

    useSystemStore.setState({
      accountEnabled: false,
      userAccount: { isLoggedIn: false, provider: 'guest', syncStatus: 'offline' },
      emergencyInfo: 'Nhóm máu O',
      syncHistoryEnabled: false,
      history: [{ id: 'h-local-1', speaker: 'me', text: 'Xin chào', tMs: 1_700_000_001_000 }],
    });

    // 1. Without real config, bootstrap keeps Guest offline mode
    await bootstrapCloudAuth({
      config: {
        apiBaseUrl: '',
        firebaseApiKey: '',
        firebaseProjectId: '',
        googleWebClientId: '',
      },
      loadSession: async () => null,
    });
    expect(useSystemStore.getState().accountEnabled).toBe(false);

    const fakeAuth = {
      signUpWithEmail: async (email: string, _pw: string, displayName?: string) => ({
        uid: 'uid-1',
        email,
        displayName,
        provider: 'password' as const,
        idToken: 'jwt-1',
        refreshToken: 'ref-1',
        expiresAtMs: Date.now() + 3_600_000,
      }),
      signInWithEmail: async (email: string) => ({
        uid: 'uid-1',
        email,
        provider: 'password' as const,
        idToken: 'jwt-1',
        refreshToken: 'ref-1',
        expiresAtMs: Date.now() + 3_600_000,
      }),
      signInWithGoogleIdToken: async () => ({
        uid: 'uid-g-1',
        email: 'hoa@gmail.com',
        displayName: 'Hoa Nguyen',
        provider: 'google' as const,
        idToken: 'jwt-g-1',
        refreshToken: 'ref-g-1',
        expiresAtMs: Date.now() + 3_600_000,
      }),
      sendPasswordResetEmail: async () => {},
      refreshIdToken: async () => ({
        idToken: 'jwt-ref',
        refreshToken: 'ref-2',
        expiresAtMs: Date.now() + 3_600_000,
      }),
      deleteAccount: async () => {
        deletedFirebaseCalled = true;
      },
    };

    const fakeApi: ApiSyncClient = {
      getMe: async () => ({
        id: '11111111-1111-4111-8111-111111111111',
        email: 'an@example.com',
        displayName: 'An',
        authProvider: 'password',
      }),
      deleteMe: async () => {
        deletedMeCalled = true;
      },
      getSettings: async () => ({
        fontLevel: 2,
        highContrast: false,
        speechRate: 1.0,
        dominantHand: 'right',
        voiceGender: 'male',
        emergencyInfo: 'Nhóm máu O',
        syncHistoryEnabled: false,
      }),
      putSettings: async (payload) => {
        savedSettingsEmergency = payload.emergencyInfo ?? '';
      },
      listHistory: async () => ({ items: [] }),
      syncHistory: async (items) => {
        historySyncedCount += items.length;
        return {
          items: [
            ...items,
            {
              id: 'h-remote-2',
              speaker: 'other',
              text: 'Chào bạn từ máy cũ',
              createdAt: '2026-12-15T10:00:00.000Z',
            },
          ],
        };
      },
      deleteHistoryEntry: async () => {},
      clearHistory: async () => {},
      listLibraryPacks: async () => [],
      pushOps: async (ops) => {
        pushedOpsCount += ops.length;
        return {
          results: ops.map((op, i) => ({
            opId: op.opId,
            status: 'APPLIED',
            item: { ...op, seq: i + 1 },
          })),
        };
      },
      pullSince: async () => ({ items: [], nextCursor: pushedOpsCount }),
    };

    const testDeps = {
      config: {
        apiBaseUrl: 'https://api.handtalk.test',
        firebaseApiKey: 'key-test',
        firebaseProjectId: 'proj-test',
        googleWebClientId: 'web-client-test.apps.googleusercontent.com',
      },
      authClient: fakeAuth,
      apiClient: fakeApi,
      saveSession: async (json: string) => {
        storedSecureSession = json;
      },
      loadSession: async () => storedSecureSession,
      clearSession: async () => {
        storedSecureSession = null;
      },
      googleSignIn: async () => ({
        idToken: 'google-native-token',
        email: 'hoa@gmail.com',
        displayName: 'Hoa Nguyen',
      }),
      googleSignOut: async () => {},
    };

    useCardsStore.getState().createCard({ content: 'Thẻ tạo khi là Khách', topic: 'Chào hỏi' });

    // 2. Sign up with Email -> migrates Guest cards & SOS, skips history since syncHistoryEnabled=false
    await signUpWithEmailAccount(
      { email: 'an@example.com', password: 'password123', displayName: 'An' },
      testDeps
    );
    expect(useSystemStore.getState().userAccount.isLoggedIn).toBe(true);
    expect(useSystemStore.getState().userAccount.syncStatus).toBe('synced');
    expect(pushedOpsCount).toBeGreaterThanOrEqual(1);
    expect(savedSettingsEmergency).toBe('Nhóm máu O');
    expect(historySyncedCount).toBe(0);
    expect(storedSecureSession).not.toBeNull();

    // 3. Turn on opt-in history sync -> syncAccountDataNow merges local + remote history
    useSystemStore.getState().setSyncHistoryEnabled(true);
    await syncAccountDataNow({}, testDeps);
    expect(historySyncedCount).toBe(1);
    expect(
      useSystemStore.getState().history.some((h) => h.text === 'Chào bạn từ máy cũ')
    ).toBe(true);

    // 4. Logout (keep_local) -> returns cleanly to Guest while keeping local cards
    await logoutAccount('keep_local', testDeps);
    expect(useSystemStore.getState().userAccount.isLoggedIn).toBe(false);
    expect(useSystemStore.getState().userAccount.provider).toBe('guest');
    expect(storedSecureSession).toBeNull();
    expect(
      useCardsStore
        .getState()
        .listCards({ scope: 'mine' })
        .some((c) => c.content === 'Thẻ tạo khi là Khách')
    ).toBe(true);

    // 5. Sign in with Google OAuth -> exchanges native token & syncs
    const gSession = await signInWithGoogleAccount(testDeps);
    expect(gSession.provider).toBe('google');
    expect(useSystemStore.getState().userAccount.provider).toBe('google');
    expect(useSystemStore.getState().userAccount.isLoggedIn).toBe(true);

    // 6. Delete account permanently -> calls DELETE /v1/me AND Firebase deleteAccount AND clears session
    await deleteAccountPermanently(testDeps);
    expect(deletedMeCalled).toBe(true);
    expect(deletedFirebaseCalled).toBe(true);
    expect(useSystemStore.getState().userAccount.isLoggedIn).toBe(false);
    expect(storedSecureSession).toBeNull();
  });
});
