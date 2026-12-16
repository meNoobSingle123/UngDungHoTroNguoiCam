import type {
  CardSyncTransport,
  OutboxOp,
  RemoteCardPage,
  RemoteSyncResponse,
} from '../../features/cards/cardStore.ts';
import type { DominantHand, VoiceGender } from '../../core/store/systemStatus.ts';
import type { FontScaleLevel } from '../../core/theme/tokens.ts';

export interface BackendProfile {
  id: string;
  email?: string;
  displayName?: string;
  authProvider?: string;
  createdAt?: string;
  lastSeenAt?: string;
}

export interface BackendSettingsPayload {
  fontLevel: number;
  highContrast: boolean;
  speechRate: number;
  dominantHand: DominantHand;
  voiceGender?: VoiceGender;
  emergencyInfo?: string;
  syncHistoryEnabled?: boolean;
}

export interface BackendHistoryItem {
  id: string;
  speaker: 'me' | 'other';
  text: string;
  createdAt: string;
}

export interface BackendHistoryListResponse {
  items: BackendHistoryItem[];
}

export interface LibraryPackSummary {
  id: string;
  version: string;
  wordCount: number;
  url: string;
  sha256: string;
}

export interface ApiSyncClientOptions {
  baseUrl: string;
  getIdToken: () => Promise<string | null>;
  fetchImpl?: typeof fetch;
}

const FONT_LEVEL_TO_INT: Record<FontScaleLevel, number> = {
  small: 0,
  medium: 1,
  large: 2,
  max: 3,
};

const INT_TO_FONT_LEVEL: readonly FontScaleLevel[] = ['small', 'medium', 'large', 'max'];

export function mapFontLevelToDto(level: FontScaleLevel): number {
  return FONT_LEVEL_TO_INT[level] ?? 1;
}

export function mapDtoToFontLevel(value: number | undefined): FontScaleLevel {
  if (typeof value !== 'number' || value < 0 || value > 3) {
    return 'medium';
  }
  return INT_TO_FONT_LEVEL[Math.round(value)] ?? 'medium';
}

export class ApiHttpError extends Error {
  readonly status: number;
  readonly detail?: string;

  constructor(status: number, message: string, detail?: string) {
    super(message);
    this.name = 'ApiHttpError';
    this.status = status;
    this.detail = detail;
  }
}

export interface ApiSyncClient extends CardSyncTransport {
  getMe(): Promise<BackendProfile>;
  deleteMe(): Promise<void>;
  getSettings(): Promise<BackendSettingsPayload>;
  putSettings(payload: BackendSettingsPayload): Promise<void>;
  listHistory(limit?: number): Promise<BackendHistoryListResponse>;
  syncHistory(items: BackendHistoryItem[]): Promise<BackendHistoryListResponse>;
  deleteHistoryEntry(entryId: string): Promise<void>;
  clearHistory(): Promise<void>;
  listLibraryPacks(): Promise<LibraryPackSummary[]>;
}

/**
 * Contract-first HTTP sync client matching docs/api/openapi.yaml.
 * Uses Firebase ID token Bearer auth and is only invoked for explicit cloud sync
 * when accountEnabled is true; core offline flows never depend on network calls.
 */
export function createApiSyncClient(options: ApiSyncClientOptions): ApiSyncClient {
  const cleanBase = options.baseUrl.replace(/\/+$/, '');
  const doFetch = options.fetchImpl ?? fetch;

  async function requestJson<T>(
    path: string,
    init: { method?: string; body?: unknown; auth?: boolean } = {}
  ): Promise<T> {
    const headers: Record<string, string> = {
      Accept: 'application/json',
    };
    if (init.body !== undefined) {
      headers['Content-Type'] = 'application/json';
    }
    if (init.auth !== false) {
      const token = await options.getIdToken();
      if (!token) {
        throw new ApiHttpError(401, 'Thiếu phiên đăng nhập Firebase hợp lệ.');
      }
      headers.Authorization = `Bearer ${token}`;
    }

    const res = await doFetch(`${cleanBase}${path}`, {
      method: init.method ?? 'GET',
      headers,
      body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
    });

    if (!res.ok) {
      let detail: string | undefined;
      try {
        const problem = (await res.json()) as { title?: string; detail?: string };
        detail = problem.detail ?? problem.title;
      } catch {
        // Non-JSON error body
      }
      throw new ApiHttpError(
        res.status,
        detail ? `Lỗi máy chủ (${res.status}): ${detail}` : `Lỗi máy chủ (${res.status}).`,
        detail
      );
    }

    if (res.status === 204) {
      return undefined as T;
    }
    const text = await res.text();
    return (text ? JSON.parse(text) : undefined) as T;
  }

  return {
    getMe() {
      return requestJson<BackendProfile>('/v1/me');
    },
    deleteMe() {
      return requestJson<void>('/v1/me', { method: 'DELETE' });
    },
    getSettings() {
      return requestJson<BackendSettingsPayload>('/v1/settings');
    },
    putSettings(payload) {
      return requestJson<void>('/v1/settings', { method: 'PUT', body: payload });
    },
    listHistory(limit = 200) {
      const safeLimit = Math.min(200, Math.max(1, Math.floor(limit)));
      return requestJson<BackendHistoryListResponse>(`/v1/history?limit=${safeLimit}`);
    },
    syncHistory(items) {
      return requestJson<BackendHistoryListResponse>('/v1/history/sync', {
        method: 'POST',
        body: { items },
      });
    },
    deleteHistoryEntry(entryId) {
      return requestJson<void>(`/v1/history/${encodeURIComponent(entryId)}`, {
        method: 'DELETE',
      });
    },
    clearHistory() {
      return requestJson<void>('/v1/history', { method: 'DELETE' });
    },
    listLibraryPacks() {
      return requestJson<LibraryPackSummary[]>('/v1/library/packs', { auth: false });
    },
    pushOps(ops: OutboxOp[]): Promise<RemoteSyncResponse> {
      return requestJson<RemoteSyncResponse>('/v1/cards/sync', {
        method: 'POST',
        body: { ops },
      });
    },
    pullSince(sinceSeq: number, limit: number): Promise<RemoteCardPage> {
      const safeSince = Math.max(0, Math.floor(sinceSeq));
      const safeLimit = Math.min(500, Math.max(1, Math.floor(limit)));
      return requestJson<RemoteCardPage>(`/v1/cards?since=${safeSince}&limit=${safeLimit}`);
    },
  };
}
