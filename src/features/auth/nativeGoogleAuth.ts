import { NativeModules, Platform } from 'react-native';

export interface NativeGoogleSignInResult {
  idToken: string;
  email?: string;
  displayName?: string;
}

interface HandTalkGoogleAuthNativeModule {
  signInWithGoogle(webClientId: string): Promise<NativeGoogleSignInResult>;
  signOutGoogle(): Promise<void>;
  saveSecureItem(key: string, value: string): Promise<void>;
  getSecureItem(key: string): Promise<string | null>;
  deleteSecureItem(key: string): Promise<void>;
}

const SESSION_STORAGE_KEY = 'handtalk_firebase_session_v1';
const memoryFallbackStore = new Map<string, string>();

function getNativeModule(): HandTalkGoogleAuthNativeModule | null {
  if (Platform.OS !== 'android') return null;
  const mod = NativeModules?.HandTalkGoogleAuth as HandTalkGoogleAuthNativeModule | undefined;
  return mod && typeof mod.signInWithGoogle === 'function' ? mod : null;
}

export function isNativeGoogleSignInAvailable(): boolean {
  return getNativeModule() !== null;
}

export async function signInWithNativeGoogle(
  webClientId: string
): Promise<NativeGoogleSignInResult> {
  const mod = getNativeModule();
  if (!mod) {
    throw new Error('Đăng nhập Google chỉ hỗ trợ trên ứng dụng Android đã cài đặt.');
  }
  return mod.signInWithGoogle(webClientId);
}

export async function signOutNativeGoogle(): Promise<void> {
  const mod = getNativeModule();
  if (!mod) return;
  try {
    await mod.signOutGoogle();
  } catch {
    // Best-effort clear credential state
  }
}

export async function saveSecureSession(serializedJson: string): Promise<void> {
  const mod = getNativeModule();
  if (mod) {
    await mod.saveSecureItem(SESSION_STORAGE_KEY, serializedJson);
    return;
  }
  memoryFallbackStore.set(SESSION_STORAGE_KEY, serializedJson);
}

export async function loadSecureSession(): Promise<string | null> {
  const mod = getNativeModule();
  if (mod) {
    return mod.getSecureItem(SESSION_STORAGE_KEY);
  }
  return memoryFallbackStore.get(SESSION_STORAGE_KEY) ?? null;
}

export async function clearSecureSession(): Promise<void> {
  const mod = getNativeModule();
  if (mod) {
    await mod.deleteSecureItem(SESSION_STORAGE_KEY);
    return;
  }
  memoryFallbackStore.delete(SESSION_STORAGE_KEY);
}
