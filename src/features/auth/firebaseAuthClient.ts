export type FirebaseSignInProvider = 'password' | 'google';

export interface FirebaseAuthSession {
  uid: string;
  email: string;
  displayName?: string;
  provider: FirebaseSignInProvider;
  idToken: string;
  refreshToken: string;
  expiresAtMs: number;
}

export class FirebaseAuthError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'FirebaseAuthError';
    this.code = code;
  }
}

export interface FirebaseAuthClientOptions {
  apiKey: string;
  fetchImpl?: typeof fetch;
  nowMs?: () => number;
}

const IDENTITY_BASE = 'https://identitytoolkit.googleapis.com/v1';
const SECURE_TOKEN_BASE = 'https://securetoken.googleapis.com/v1';

export function mapFirebaseErrorCodeToVi(rawCode: string | undefined): string {
  const code = (rawCode ?? '').split(':')[0].trim().toUpperCase();
  switch (code) {
    case 'EMAIL_EXISTS':
      return 'Email này đã được đăng ký. Bạn hãy chuyển sang mục Đăng nhập.';
    case 'INVALID_EMAIL':
      return 'Địa chỉ email chưa đúng định dạng.';
    case 'WEAK_PASSWORD':
      return 'Mật khẩu cần ít nhất 6 ký tự.';
    case 'EMAIL_NOT_FOUND':
    case 'INVALID_PASSWORD':
    case 'INVALID_LOGIN_CREDENTIALS':
      return 'Email hoặc mật khẩu chưa đúng.';
    case 'USER_DISABLED':
      return 'Tài khoản này đang bị tạm khóa.';
    case 'TOO_MANY_ATTEMPTS_TRY_LATER':
      return 'Bạn đã thử quá nhiều lần. Vui lòng chờ ít phút rồi thử lại.';
    case 'OPERATION_NOT_ALLOWED':
      return 'Phương thức đăng nhập này chưa được bật trên hệ thống.';
    case 'TOKEN_EXPIRED':
    case 'INVALID_REFRESH_TOKEN':
      return 'Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.';
    case 'CREDENTIAL_TOO_OLD_LOGIN_AGAIN':
      return 'Để bảo mật, vui lòng đăng nhập lại trước khi thực hiện thao tác này.';
    default:
      return 'Không thể kết nối xác thực. Vui lòng kiểm tra mạng và thử lại.';
  }
}

export interface FirebaseAuthClient {
  signUpWithEmail(
    email: string,
    password: string,
    displayName?: string
  ): Promise<FirebaseAuthSession>;
  signInWithEmail(email: string, password: string): Promise<FirebaseAuthSession>;
  signInWithGoogleIdToken(googleIdToken: string): Promise<FirebaseAuthSession>;
  sendPasswordResetEmail(email: string): Promise<void>;
  refreshIdToken(refreshToken: string): Promise<{
    idToken: string;
    refreshToken: string;
    expiresAtMs: number;
  }>;
  deleteAccount(idToken: string): Promise<void>;
}

export function createFirebaseAuthClient(
  options: FirebaseAuthClientOptions
): FirebaseAuthClient {
  const apiKey = options.apiKey.trim();
  const doFetch = options.fetchImpl ?? fetch;
  const nowMs = options.nowMs ?? (() => Date.now());

  async function postJson<T>(url: string, body: unknown): Promise<T> {
    let res: Response;
    try {
      res = await doFetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify(body),
      });
    } catch {
      throw new FirebaseAuthError(
        'NETWORK_ERROR',
        'Không có kết nối mạng. Bạn vẫn có thể dùng các tính năng offline trên máy.'
      );
    }

    const text = await res.text();
    let parsed: Record<string, unknown> = {};
    try {
      parsed = text ? (JSON.parse(text) as Record<string, unknown>) : {};
    } catch {
      parsed = {};
    }

    if (!res.ok) {
      const errObj = parsed.error as { message?: string } | undefined;
      const rawCode = errObj?.message ?? `HTTP_${res.status}`;
      throw new FirebaseAuthError(rawCode, mapFirebaseErrorCodeToVi(rawCode));
    }

    return parsed as T;
  }

  function computeExpiry(expiresInSecRaw: string | number | undefined): number {
    const sec = Number(expiresInSecRaw ?? 3600);
    const safeSec = Number.isFinite(sec) && sec > 60 ? sec : 3600;
    // Refresh 60s early before strict expiry
    return nowMs() + (safeSec - 60) * 1000;
  }

  return {
    async signUpWithEmail(email, password, displayName) {
      const cleanEmail = email.trim();
      const cleanName = displayName?.trim() || undefined;
      const data = await postJson<{
        localId: string;
        email: string;
        idToken: string;
        refreshToken: string;
        expiresIn: string;
      }>(`${IDENTITY_BASE}/accounts:signUp?key=${encodeURIComponent(apiKey)}`, {
        email: cleanEmail,
        password,
        returnSecureToken: true,
      });

      let finalIdToken = data.idToken;
      let finalRefreshToken = data.refreshToken;
      let finalExpiresIn = data.expiresIn;

      if (cleanName) {
        try {
          const updated = await postJson<{
            idToken?: string;
            refreshToken?: string;
            expiresIn?: string;
          }>(`${IDENTITY_BASE}/accounts:update?key=${encodeURIComponent(apiKey)}`, {
            idToken: data.idToken,
            displayName: cleanName,
            returnSecureToken: true,
          });
          if (updated.idToken) finalIdToken = updated.idToken;
          if (updated.refreshToken) finalRefreshToken = updated.refreshToken;
          if (updated.expiresIn) finalExpiresIn = updated.expiresIn;
        } catch {
          // Account creation succeeded; keep initial tokens even if displayName update fails
        }
      }

      return {
        uid: data.localId,
        email: data.email || cleanEmail,
        displayName: cleanName,
        provider: 'password',
        idToken: finalIdToken,
        refreshToken: finalRefreshToken,
        expiresAtMs: computeExpiry(finalExpiresIn),
      };
    },

    async signInWithEmail(email, password) {
      const cleanEmail = email.trim();
      const data = await postJson<{
        localId: string;
        email: string;
        displayName?: string;
        idToken: string;
        refreshToken: string;
        expiresIn: string;
      }>(`${IDENTITY_BASE}/accounts:signInWithPassword?key=${encodeURIComponent(apiKey)}`, {
        email: cleanEmail,
        password,
        returnSecureToken: true,
      });

      return {
        uid: data.localId,
        email: data.email || cleanEmail,
        displayName: data.displayName || undefined,
        provider: 'password',
        idToken: data.idToken,
        refreshToken: data.refreshToken,
        expiresAtMs: computeExpiry(data.expiresIn),
      };
    },

    async signInWithGoogleIdToken(googleIdToken) {
      const data = await postJson<{
        localId: string;
        email?: string;
        displayName?: string;
        fullName?: string;
        idToken: string;
        refreshToken: string;
        expiresIn: string;
      }>(`${IDENTITY_BASE}/accounts:signInWithIdp?key=${encodeURIComponent(apiKey)}`, {
        postBody: `id_token=${encodeURIComponent(googleIdToken)}&providerId=google.com`,
        requestUri: 'https://handtalk.local',
        returnIdpCredential: true,
        returnSecureToken: true,
      });

      return {
        uid: data.localId,
        email: data.email ?? '',
        displayName: data.displayName || data.fullName || undefined,
        provider: 'google',
        idToken: data.idToken,
        refreshToken: data.refreshToken,
        expiresAtMs: computeExpiry(data.expiresIn),
      };
    },

    async sendPasswordResetEmail(email) {
      await postJson(`${IDENTITY_BASE}/accounts:sendOobCode?key=${encodeURIComponent(apiKey)}`, {
        requestType: 'PASSWORD_RESET',
        email: email.trim(),
      });
    },

    async refreshIdToken(refreshToken) {
      const data = await postJson<{
        id_token: string;
        refresh_token: string;
        expires_in: string;
      }>(`${SECURE_TOKEN_BASE}/token?key=${encodeURIComponent(apiKey)}`, {
        grant_type: 'refresh_token',
        refresh_token: refreshToken,
      });
      return {
        idToken: data.id_token,
        refreshToken: data.refresh_token || refreshToken,
        expiresAtMs: computeExpiry(data.expires_in),
      };
    },

    async deleteAccount(idToken) {
      await postJson(`${IDENTITY_BASE}/accounts:delete?key=${encodeURIComponent(apiKey)}`, {
        idToken,
      });
    },
  };
}
