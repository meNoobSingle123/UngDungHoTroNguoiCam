import { create } from 'zustand';
import defaultCardsJson from '../../features/cards/defaultCards.json';
import {
  CardStore,
  type CardFilterScope,
  type CardRecord,
  type CardSyncTransport,
  type DefaultCardSeed,
  type LogoutSyncChoice,
  type UndoDeleteInfo,
} from '../../features/cards/cardStore.ts';
import {
  registerHistoryPersistListener,
  registerSettingsPersistListener,
  useSystemStore,
  type ConversationEntry,
  type PersistedSettingsSnapshot,
} from '../store/systemStatus.ts';

const UI_UNDO_WINDOW_MS = 6000;
const STARTER_CARD_SEED_KEY = 'starter_personal_card_seeded_v1';
const STARTER_PERSONAL_CARD: CardRecord = {
  id: '00000000-0000-4000-8000-000000000001',
  content: 'Tôi là người khiếm thính, xin vui lòng nói chậm hoặc gõ giúp tôi.',
  topic: 'Chào hỏi',
  pinned: false,
  updatedAt: '2026-01-01T00:00:00.000Z',
  deleted: false,
  isDefault: false,
};

const defaultCards = defaultCardsJson as DefaultCardSeed[];
const cardStoreInstance = new CardStore({
  defaultCards,
  syncEnabled: false,
});
// Seed 1 editable/deletable starter card for brand-new users (overridden by SQLite hydrate if already deleted).
cardStoreInstance.hydratePersonalCards([STARTER_PERSONAL_CARD]);

interface SqliteDbLike {
  execAsync(sql: string): Promise<void>;
  runAsync(sql: string, ...params: unknown[]): Promise<unknown>;
  getAllAsync<T>(sql: string): Promise<T[]>;
}

let cachedDb: SqliteDbLike | null = null;
let sqliteWriteQueue: Promise<void> = Promise.resolve();
let inFlightHydrate: Promise<void> | null = null;
let pendingSettingsTimer: ReturnType<typeof setTimeout> | null = null;
let latestSettingsSnapshot: Required<PersistedSettingsSnapshot> | null = null;

function enqueueSqliteWrite(task: (db: SqliteDbLike) => Promise<unknown>): Promise<void> {
  const run = sqliteWriteQueue.then(async () => {
    const db = await getSqliteDb();
    if (!db) return;
    await task(db);
  });
  sqliteWriteQueue = run.catch(() => {});
  return run;
}

async function getSqliteDb(): Promise<SqliteDbLike | null> {
  if (cachedDb) return cachedDb;
  try {
    const SQLite = await import('expo-sqlite');
    const db = (await SQLite.openDatabaseAsync('sign_comm.db')) as unknown as SqliteDbLike;
    await db.execAsync(
      'CREATE TABLE IF NOT EXISTS cards (id TEXT PRIMARY KEY, content TEXT NOT NULL, topic TEXT, icon TEXT, pinned INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL, deleted INTEGER NOT NULL DEFAULT 0);' +
        'CREATE TABLE IF NOT EXISTS app_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);' +
        'CREATE TABLE IF NOT EXISTS conversation_history (id TEXT PRIMARY KEY, speaker TEXT NOT NULL, text TEXT NOT NULL, t_ms INTEGER NOT NULL);'
    );
    cachedDb = db;
    return db;
  } catch {
    return null;
  }
}

async function persistCardRecord(card: CardRecord): Promise<void> {
  await enqueueSqliteWrite((db) =>
    db.runAsync(
      'INSERT OR REPLACE INTO cards (id, content, topic, icon, pinned, updated_at, deleted) VALUES (?, ?, ?, ?, ?, ?, ?);',
      card.id,
      card.content,
      card.topic ?? null,
      card.icon ?? null,
      card.pinned ? 1 : 0,
      card.updatedAt,
      card.deleted ? 1 : 0
    )
  ).then(() => undefined);
}

function scheduleSettingsPersist(
  settings: Required<PersistedSettingsSnapshot>
): void {
  latestSettingsSnapshot = settings;
  if (pendingSettingsTimer) {
    clearTimeout(pendingSettingsTimer);
  }
  // Coalesce rapid settings taps or emergency-info typing so SQLite never stalls keystrokes.
  pendingSettingsTimer = setTimeout(() => {
    pendingSettingsTimer = null;
    const snapshotToSave = latestSettingsSnapshot;
    latestSettingsSnapshot = null;
    if (!snapshotToSave) return;
    enqueueSqliteWrite((db) =>
      db.runAsync(
        'INSERT OR REPLACE INTO app_settings (key, value) VALUES (?, ?);',
        'preferences',
        JSON.stringify(snapshotToSave)
      )
    ).catch(() => {});
  }, 250);
  const maybeTimer = pendingSettingsTimer as unknown as { unref?: () => void };
  maybeTimer.unref?.();
}

registerSettingsPersistListener((settings) => {
  scheduleSettingsPersist(settings);
});

async function persistHistoryEntry(entry: ConversationEntry): Promise<void> {
  await enqueueSqliteWrite((db) =>
    db.runAsync(
      'INSERT OR REPLACE INTO conversation_history (id, speaker, text, t_ms) VALUES (?, ?, ?, ?);',
      entry.id,
      entry.speaker,
      entry.text,
      entry.tMs
    )
  ).then(() => undefined);
}

async function removeHistoryEntryDb(id: string): Promise<void> {
  await enqueueSqliteWrite((db) =>
    db.runAsync('DELETE FROM conversation_history WHERE id = ?;', id)
  ).then(() => undefined);
}

async function clearHistoryDb(): Promise<void> {
  await enqueueSqliteWrite((db) =>
    db.runAsync('DELETE FROM conversation_history;')
  ).then(() => undefined);
}

registerHistoryPersistListener({
  onAdd: (entry) => {
    persistHistoryEntry(entry).catch(() => {});
  },
  onRemove: (id) => {
    removeHistoryEntryDb(id).catch(() => {});
  },
  onClear: () => {
    clearHistoryDb().catch(() => {});
  },
});

export interface CardsUiState {
  revision: number;
  pinnedCards: CardRecord[];
  lastError: string | null;
  undoAvailableUntilMs: number | null;
  undoInfo: UndoDeleteInfo | null;
  isHydrating: boolean;
  hasHydrated: boolean;
  isSyncing: boolean;
  lastSyncAtMs: number | null;
  syncError: string | null;
  hydrateSqlite: () => Promise<void>;
  setSyncingState: (patch: {
    isSyncing?: boolean;
    lastSyncAtMs?: number | null;
    syncError?: string | null;
  }) => void;
  setCloudSyncEnabled: (enabled: boolean) => void;
  getPendingOutboxCount: () => number;
  syncCardsWithServer: (
    transport: CardSyncTransport,
    options?: { includeExistingLocalCards?: boolean }
  ) => Promise<void>;
  applyLogoutSyncChoice: (
    choice: LogoutSyncChoice,
    transport?: CardSyncTransport
  ) => Promise<void>;
  persistMergedHistory: (entries: ConversationEntry[]) => Promise<void>;
  listCards: (filter?: { scope?: CardFilterScope; topic?: string; query?: string }) => CardRecord[];
  getPinnedCards: () => CardRecord[];
  createCard: (input: { content: string; topic?: string; pinned?: boolean }) => void;
  editCard: (id: string, patch: { content?: string; topic?: string; pinned?: boolean }) => void;
  deleteCard: (id: string) => void;
  deleteCards: (ids: readonly string[]) => void;
  undoDelete: () => void;
  dismissUndo: () => void;
  togglePin: (id: string) => void;
  clearError: () => void;
}

export const useCardsStore = create<CardsUiState>((set, get) => ({
  revision: 0,
  pinnedCards: cardStoreInstance.getPinnedCards(),
  lastError: null,
  undoAvailableUntilMs: null,
  undoInfo: null,
  isHydrating: false,
  hasHydrated: false,
  isSyncing: false,
  lastSyncAtMs: null,
  syncError: null,

  setSyncingState: (patch) =>
    set((s) => ({
      isSyncing: patch.isSyncing ?? s.isSyncing,
      lastSyncAtMs: patch.lastSyncAtMs !== undefined ? patch.lastSyncAtMs : s.lastSyncAtMs,
      syncError: patch.syncError !== undefined ? patch.syncError : s.syncError,
    })),

  setCloudSyncEnabled: (enabled) => {
    cardStoreInstance.setSyncEnabled(enabled);
    if (!enabled) {
      cardStoreInstance.resetSyncCursor();
    }
  },

  getPendingOutboxCount: () => cardStoreInstance.getPendingOutboxCount(),

  syncCardsWithServer: async (transport, options) => {
    set({ isSyncing: true, syncError: null });
    try {
      cardStoreInstance.setSyncEnabled(true);
      if (options?.includeExistingLocalCards) {
        cardStoreInstance.enqueueAllPersonalCardsForSync();
      }
      await cardStoreInstance.syncWithServer(transport);
      const personalCards = cardStoreInstance.getAllPersonalCards();
      for (const rec of personalCards) {
        await persistCardRecord(rec);
      }
      set((s) => ({
        revision: s.revision + 1,
        pinnedCards: cardStoreInstance.getPinnedCards(),
        isSyncing: false,
        lastSyncAtMs: Date.now(),
        syncError: null,
      }));
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Đồng bộ thẻ chưa thành công.';
      set({ isSyncing: false, syncError: msg });
      throw err;
    }
  },

  applyLogoutSyncChoice: async (choice, transport) => {
    await cardStoreInstance.handleLogout(choice, transport);
    if (choice === 'discard_unsynced') {
      await enqueueSqliteWrite((db) => db.runAsync('DELETE FROM cards;'));
    }
    cardStoreInstance.setSyncEnabled(false);
    cardStoreInstance.resetSyncCursor();
    set((s) => ({
      revision: s.revision + 1,
      pinnedCards: cardStoreInstance.getPinnedCards(),
      isSyncing: false,
      syncError: null,
    }));
  },

  persistMergedHistory: async (entries) => {
    useSystemStore.getState().replaceHistoryEntries(entries);
    await enqueueSqliteWrite(async (db) => {
      await db.runAsync('DELETE FROM conversation_history;');
      for (const entry of entries) {
        await db.runAsync(
          'INSERT OR REPLACE INTO conversation_history (id, speaker, text, t_ms) VALUES (?, ?, ?, ?);',
          entry.id,
          entry.speaker,
          entry.text,
          entry.tMs
        );
      }
    });
  },

  hydrateSqlite: async () => {
    if (inFlightHydrate) return inFlightHydrate;
    inFlightHydrate = (async () => {
      set({ isHydrating: true });
      const db = await getSqliteDb();
      if (!db) {
        set({ isHydrating: false, hasHydrated: true });
        return;
      }

      try {
        const cardRows = await db.getAllAsync<{
          id: string;
          content: string;
          topic: string | null;
          icon: string | null;
          pinned: number;
          updated_at: string;
          deleted: number;
        }>('SELECT id, content, topic, icon, pinned, updated_at, deleted FROM cards;');

        const prefRows = await db.getAllAsync<{ key: string; value: string }>(
          'SELECT key, value FROM app_settings;'
        );
        const alreadySeededStarter = prefRows.some((r) => r.key === STARTER_CARD_SEED_KEY);

        if (cardRows.length > 0) {
          cardStoreInstance.hydratePersonalCards(
            cardRows.map((row) => ({
              id: row.id,
              content: row.content,
              topic: row.topic ?? undefined,
              icon: row.icon ?? undefined,
              pinned: row.pinned === 1,
              updatedAt: row.updated_at,
              deleted: row.deleted === 1,
              isDefault: false,
            }))
          );
          if (!alreadySeededStarter) {
            await persistCardRecord(STARTER_PERSONAL_CARD);
            await enqueueSqliteWrite((d) =>
              d.runAsync(
                'INSERT OR REPLACE INTO app_settings (key, value) VALUES (?, ?);',
                STARTER_CARD_SEED_KEY,
                '1'
              )
            );
          }
          set((s) => ({
            revision: s.revision + 1,
            pinnedCards: cardStoreInstance.getPinnedCards(),
          }));
        } else if (!alreadySeededStarter) {
          await persistCardRecord(STARTER_PERSONAL_CARD);
          await enqueueSqliteWrite((d) =>
            d.runAsync(
              'INSERT OR REPLACE INTO app_settings (key, value) VALUES (?, ?);',
              STARTER_CARD_SEED_KEY,
              '1'
            )
          );
        }

        const pref = prefRows.find((r) => r.key === 'preferences');
        if (pref) {
          const parsed = JSON.parse(pref.value) as PersistedSettingsSnapshot;
          useSystemStore.getState().applyPersistedSettings(parsed);
        }

        const historyRows = await db.getAllAsync<{
          id: string;
          speaker: string;
          text: string;
          t_ms: number;
        }>('SELECT id, speaker, text, t_ms FROM conversation_history ORDER BY t_ms ASC;');
        if (historyRows && historyRows.length > 0) {
          useSystemStore.setState({
            history: historyRows.map((r) => ({
              id: r.id,
              speaker: r.speaker === 'other' ? 'other' : 'me',
              text: r.text,
              tMs: r.t_ms,
            })),
          });
        }
      } catch {
        // Safe fallback when SQLite rows are empty or unreadable in tests.
      } finally {
        set({ isHydrating: false, hasHydrated: true });
        inFlightHydrate = null;
      }
    })();
    return inFlightHydrate;
  },

  listCards: (filter) => {
    void get().revision;
    return cardStoreInstance.listVisibleCards(filter);
  },

  getPinnedCards: () => {
    void get().revision;
    return cardStoreInstance.getPinnedCards();
  },

  createCard: (input) => {
    try {
      const created = cardStoreInstance.createCard(input);
      persistCardRecord(created).catch(() => {});
      set((s) => ({
        revision: s.revision + 1,
        pinnedCards: cardStoreInstance.getPinnedCards(),
        lastError: null,
      }));
    } catch (err) {
      set({ lastError: err instanceof Error ? err.message : String(err) });
    }
  },

  editCard: (id, patch) => {
    try {
      const updated = cardStoreInstance.editCard(id, patch);
      persistCardRecord(updated).catch(() => {});
      set((s) => ({
        revision: s.revision + 1,
        pinnedCards: cardStoreInstance.getPinnedCards(),
        lastError: null,
      }));
    } catch (err) {
      set({ lastError: err instanceof Error ? err.message : String(err) });
    }
  },

  deleteCard: (id) => {
    get().deleteCards([id]);
  },

  deleteCards: (ids) => {
    try {
      const now = Date.now();
      const deletedList = cardStoreInstance.deleteCards(ids, now, UI_UNDO_WINDOW_MS);
      for (const rec of deletedList) {
        persistCardRecord(rec).catch(() => {});
      }
      const nextUndo = cardStoreInstance.getPendingUndoInfo(now);
      set((s) => ({
        revision: s.revision + 1,
        pinnedCards: cardStoreInstance.getPinnedCards(),
        lastError: null,
        undoAvailableUntilMs: nextUndo?.expiresAtMs ?? null,
        undoInfo: nextUndo,
      }));
    } catch (err) {
      set({ lastError: err instanceof Error ? err.message : String(err) });
    }
  },

  undoDelete: () => {
    const now = Date.now();
    const restoredList = cardStoreInstance.undoLastDeleteBatch(now);
    for (const rec of restoredList) {
      persistCardRecord(rec).catch(() => {});
    }
    const nextUndo = cardStoreInstance.getPendingUndoInfo(now);
    set((s) => ({
      revision: restoredList.length > 0 ? s.revision + 1 : s.revision,
      pinnedCards: restoredList.length > 0 ? cardStoreInstance.getPinnedCards() : s.pinnedCards,
      undoAvailableUntilMs: nextUndo?.expiresAtMs ?? null,
      undoInfo: nextUndo,
    }));
  },

  dismissUndo: () => {
    cardStoreInstance.clearUndoStack();
    set({
      undoAvailableUntilMs: null,
      undoInfo: null,
    });
  },

  togglePin: (id) => {
    try {
      const updated = cardStoreInstance.togglePin(id);
      persistCardRecord(updated).catch(() => {});
      set((s) => ({
        revision: s.revision + 1,
        pinnedCards: cardStoreInstance.getPinnedCards(),
        lastError: null,
      }));
    } catch (err) {
      set({ lastError: err instanceof Error ? err.message : String(err) });
    }
  },

  clearError: () => set({ lastError: null }),
}));
