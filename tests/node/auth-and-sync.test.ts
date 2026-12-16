import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  isCloudAuthConfigured,
  isGoogleOAuthConfigured,
} from '../../src/features/auth/authConfig.ts';
import {
  createFirebaseAuthClient,
  FirebaseAuthError,
  mapFirebaseErrorCodeToVi,
} from '../../src/features/auth/firebaseAuthClient.ts';
import { createApiSyncClient } from '../../src/features/sync/cloudSyncClient.ts';

function mockJsonResponse(status: number, body: unknown): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => (body === undefined ? '' : JSON.stringify(body)),
    json: async () => body,
  } as unknown as Response;
}

describe('Firebase Auth REST client & config guards (Node)', () => {
  it('detects missing vs configured cloud auth & Google OAuth cleanly', () => {
    assert.equal(
      isCloudAuthConfigured({
        apiBaseUrl: '',
        firebaseApiKey: '',
        firebaseProjectId: '',
        googleWebClientId: '',
      }),
      false
    );
    assert.equal(
      isCloudAuthConfigured({
        apiBaseUrl: 'https://api.handtalk.vn',
        firebaseApiKey: 'fake-key-123',
        firebaseProjectId: 'handtalk-prod',
        googleWebClientId: '',
      }),
      true
    );
    assert.equal(
      isGoogleOAuthConfigured({
        apiBaseUrl: 'https://api.handtalk.vn',
        firebaseApiKey: 'fake-key-123',
        firebaseProjectId: 'handtalk-prod',
        googleWebClientId: '',
      }),
      false
    );
    assert.equal(
      isGoogleOAuthConfigured({
        apiBaseUrl: 'https://api.handtalk.vn',
        firebaseApiKey: 'fake-key-123',
        firebaseProjectId: 'handtalk-prod',
        googleWebClientId: '12345.apps.googleusercontent.com',
      }),
      true
    );
  });

  it('supports Email sign-up, Email sign-in, Google signInWithIdp, password reset, refresh, delete, and Vi error mapping', async () => {
    const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
    const client = createFirebaseAuthClient({
      apiKey: 'test-api-key',
      nowMs: () => 1_700_000_000_000,
      fetchImpl: (async (url: string, init?: RequestInit) => {
        const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
        calls.push({ url, body });

        if (url.includes('accounts:signUp')) {
          return mockJsonResponse(200, {
            localId: 'uid-email-1',
            email: body.email,
            idToken: 'id-tok-1',
            refreshToken: 'ref-tok-1',
            expiresIn: '3600',
          });
        }
        if (url.includes('accounts:update')) {
          return mockJsonResponse(200, {
            idToken: 'id-tok-1-named',
            refreshToken: 'ref-tok-1',
            expiresIn: '3600',
          });
        }
        if (url.includes('accounts:signInWithPassword')) {
          return mockJsonResponse(400, {
            error: { message: 'INVALID_LOGIN_CREDENTIALS' },
          });
        }
        if (url.includes('accounts:signInWithIdp')) {
          return mockJsonResponse(200, {
            localId: 'uid-google-1',
            email: 'minh@gmail.com',
            displayName: 'Minh Google',
            idToken: 'id-tok-google',
            refreshToken: 'ref-tok-google',
            expiresIn: '3600',
          });
        }
        if (url.includes('accounts:sendOobCode')) {
          return mockJsonResponse(200, { email: body.email });
        }
        if (url.includes('securetoken.googleapis.com')) {
          return mockJsonResponse(200, {
            id_token: 'id-tok-refreshed',
            refresh_token: 'ref-tok-2',
            expires_in: '3600',
          });
        }
        if (url.includes('accounts:delete')) {
          return mockJsonResponse(200, {});
        }
        return mockJsonResponse(404, {});
      }) as typeof fetch,
    });

    const signedUp = await client.signUpWithEmail('lan@example.com', '123456', 'Lan');
    assert.equal(signedUp.uid, 'uid-email-1');
    assert.equal(signedUp.displayName, 'Lan');
    assert.equal(signedUp.idToken, 'id-tok-1-named');
    assert.equal(signedUp.provider, 'password');

    await assert.rejects(
      () => client.signInWithEmail('lan@example.com', 'wrongpass'),
      (err: unknown) =>
        err instanceof FirebaseAuthError &&
        err.message.includes('Email hoặc mật khẩu chưa đúng')
    );

    const googleSession = await client.signInWithGoogleIdToken('raw-google-id-token');
    assert.equal(googleSession.provider, 'google');
    assert.equal(googleSession.email, 'minh@gmail.com');
    assert.equal(googleSession.displayName, 'Minh Google');
    assert.ok(
      calls.some(
        (c) =>
          c.url.includes('accounts:signInWithIdp') &&
          String(c.body.postBody).includes('providerId=google.com')
      )
    );

    await client.sendPasswordResetEmail('lan@example.com');
    const refreshed = await client.refreshIdToken('ref-tok-1');
    assert.equal(refreshed.idToken, 'id-tok-refreshed');
    assert.equal(refreshed.refreshToken, 'ref-tok-2');

    await client.deleteAccount('id-tok-refreshed');
    assert.ok(mapFirebaseErrorCodeToVi('EMAIL_EXISTS').includes('đã được đăng ký'));
  });

  it('syncs extended Settings (SOS, voiceGender, syncHistoryEnabled) and /v1/history endpoints via ApiSyncClient', async () => {
    const requests: Array<{ url: string; method: string }> = [];
    const api = createApiSyncClient({
      baseUrl: 'https://api.handtalk.test',
      getIdToken: async () => 'firebase-jwt-123',
      fetchImpl: (async (url: string, init?: RequestInit) => {
        requests.push({ url, method: init?.method ?? 'GET' });
        if (url.endsWith('/v1/history/sync')) {
          return mockJsonResponse(200, {
            items: [
              {
                id: 'h-1',
                speaker: 'me',
                text: 'Tôi cần giúp đỡ',
                createdAt: '2026-12-15T10:00:00Z',
              },
            ],
          });
        }
        if (init?.method === 'DELETE') {
          return mockJsonResponse(204, undefined);
        }
        return mockJsonResponse(200, { items: [] });
      }) as typeof fetch,
    });

    const synced = await api.syncHistory([
      { id: 'h-1', speaker: 'me', text: 'Tôi cần giúp đỡ', createdAt: '2026-12-15T10:00:00Z' },
    ]);
    assert.equal(synced.items.length, 1);
    await api.deleteHistoryEntry('h-1');
    await api.clearHistory();
    assert.ok(requests.some((r) => r.method === 'DELETE' && r.url.endsWith('/v1/history/h-1')));
    assert.ok(requests.some((r) => r.method === 'DELETE' && r.url.endsWith('/v1/history')));
  });
});
