export interface CloudAuthConfig {
  apiBaseUrl: string;
  firebaseApiKey: string;
  firebaseProjectId: string;
  googleWebClientId: string;
}

function readEnv(key: string): string {
  const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process
    ?.env;
  return (env?.[key] ?? '').trim();
}

export function getCloudAuthConfig(): CloudAuthConfig {
  return {
    apiBaseUrl: readEnv('EXPO_PUBLIC_API_BASE_URL').replace(/\/+$/, ''),
    firebaseApiKey: readEnv('EXPO_PUBLIC_FIREBASE_API_KEY'),
    firebaseProjectId: readEnv('EXPO_PUBLIC_FIREBASE_PROJECT_ID'),
    googleWebClientId: readEnv('EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID'),
  };
}

export function isCloudAuthConfigured(config: CloudAuthConfig = getCloudAuthConfig()): boolean {
  const hasValidUrl = /^https?:\/\/.+/i.test(config.apiBaseUrl);
  return hasValidUrl && config.firebaseApiKey.length > 0;
}

export function isGoogleOAuthConfigured(config: CloudAuthConfig = getCloudAuthConfig()): boolean {
  return isCloudAuthConfigured(config) && config.googleWebClientId.length > 0;
}
