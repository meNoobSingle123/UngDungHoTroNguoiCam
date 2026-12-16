export const MAX_CARD_CONTENT_LENGTH = 140;
export const MAX_PINNED_CARDS = 8;
export const UNDO_DELETE_WINDOW_MS = 5000;

export type CardTopic = 'Ăn uống' | 'Mua bán' | 'Đi lại' | 'Y tế';
export type CardFilterScope = 'all' | 'mine';

export interface CardRecord {
  id: string;
  content: string;
  topic?: string;
  icon?: string;
  pinned: boolean;
  updatedAt: string;
  deleted: boolean;
  seq?: number;
  isDefault: boolean;
}

export interface OutboxOp {
  opId: string;
  id: string;
  content: string;
  topic?: string;
  icon?: string;
  pinned: boolean;
  updatedAt: string;
  deleted: boolean;
}

export type SyncResultStatus = 'APPLIED' | 'DUPLICATE' | 'SERVER_WINS';

export interface RemoteSyncResponse {
  results: Array<{
    opId: string;
    status: SyncResultStatus;
    item?: {
      id: string;
      content: string;
      topic?: string;
      icon?: string;
      pinned?: boolean;
      updatedAt: string;
      deleted: boolean;
      seq?: number;
    };
  }>;
}

export interface RemoteCardPage {
  items: Array<{
    id: string;
    content: string;
    topic?: string;
    icon?: string;
    pinned?: boolean;
    updatedAt: string;
    deleted: boolean;
    seq?: number;
  }>;
  nextCursor: number;
}

export type LogoutSyncChoice =
  | 'sync_then_logout'
  | 'keep_local'
  | 'discard_unsynced';

export interface DefaultCardSeed {
  id: string;
  content: string;
  topic: string;
  icon: string;
}

export interface CardSyncTransport {
  pushOps(ops: OutboxOp[]): Promise<RemoteSyncResponse>;
  pullSince(sinceSeq: number, limit: number): Promise<RemoteCardPage>;
}

export interface CardStoreOptions {
  defaultCards: readonly DefaultCardSeed[];
  syncEnabled: boolean;
  generateId?: () => string;
}

interface PendingDeleteBatch {
  cards: CardRecord[];
  expiresAtMs: number;
}

export interface UndoDeleteInfo {
  latestBatchCount: number;
  remainingBatches: number;
  totalPendingCards: number;
  expiresAtMs: number;
}

/**
 * Generates an RFC4122-shaped UUID v4 that works on both Node/Web and React Native Hermes
 * (where global `crypto` is unavailable by default).
 */
export function createHermesSafeUuid(): string {
  const g = globalThis as { crypto?: { randomUUID?: () => string } };
  if (typeof g.crypto?.randomUUID === 'function') {
    return g.crypto.randomUUID();
  }
  const hex = '0123456789abcdef';
  const timeHex = Date.now().toString(16).padStart(12, '0').slice(-12);
  let out = '';
  for (let i = 0; i < 36; i += 1) {
    if (i === 8 || i === 13 || i === 18 || i === 23) {
      out += '-';
    } else if (i === 14) {
      out += '4';
    } else if (i === 19) {
      out += hex[(Math.floor(Math.random() * 4) + 8) & 0xf];
    } else if (i < 8) {
      out += timeHex[i] ?? hex[Math.floor(Math.random() * 16)];
    } else {
      out += hex[Math.floor(Math.random() * 16)];
    }
  }
  return out;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class CardStore {
  private readonly cards = new Map<string, CardRecord>();
  private readonly outbox: OutboxOp[] = [];
  private syncEnabled: boolean;
  private readonly generateId: () => string;
  private deleteStack: PendingDeleteBatch[] = [];
  private cursorSeq = 0;

  constructor(options: CardStoreOptions) {
    this.syncEnabled = options.syncEnabled;
    this.generateId = options.generateId ?? createHermesSafeUuid;

    for (const seed of options.defaultCards) {
      if (seed.content.length > MAX_CARD_CONTENT_LENGTH) {
        throw new Error(`Default card "${seed.id}" exceeds ${MAX_CARD_CONTENT_LENGTH} chars.`);
      }
      this.cards.set(seed.id, {
        id: seed.id,
        content: seed.content,
        topic: seed.topic,
        icon: seed.icon,
        pinned: false,
        updatedAt: '1970-01-01T00:00:00.000Z',
        deleted: false,
        isDefault: true,
      });
    }
  }

  public isSyncEnabled(): boolean {
    return this.syncEnabled;
  }

  public listVisibleCards(filter: {
    scope?: CardFilterScope;
    topic?: string;
    query?: string;
  } = {}): CardRecord[] {
    const scope = filter.scope ?? 'all';
    const q = filter.query?.trim().toLowerCase() ?? '';

    return [...this.cards.values()].filter((card) => {
      if (card.deleted) return false;
      if (scope === 'mine' && card.isDefault) return false;
      if (filter.topic && card.topic !== filter.topic) return false;
      if (q && !card.content.toLowerCase().includes(q)) return false;
      return true;
    });
  }

  public getPinnedCards(): CardRecord[] {
    return [...this.cards.values()].filter((c) => !c.deleted && c.pinned);
  }

  public hydratePersonalCards(records: readonly CardRecord[]): void {
    for (const record of records) {
      const existing = this.cards.get(record.id);
      if (existing?.isDefault) {
        this.cards.set(record.id, { ...existing, pinned: Boolean(record.pinned) });
        continue;
      }
      this.cards.set(record.id, { ...record, isDefault: false });
    }
  }

  public getOutbox(): readonly OutboxOp[] {
    return [...this.outbox];
  }

  public getCursorSeq(): number {
    return this.cursorSeq;
  }

  public createCard(
    input: { content: string; topic?: string; icon?: string; pinned?: boolean },
    nowMs = Date.now()
  ): CardRecord {
    const content = input.content.trim();
    if (!content || content.length > MAX_CARD_CONTENT_LENGTH) {
      throw new Error(`Card content must be 1..${MAX_CARD_CONTENT_LENGTH} characters.`);
    }
    const pinned = Boolean(input.pinned);
    if (pinned && this.getPinnedCards().length >= MAX_PINNED_CARDS) {
      throw new Error(`Cannot pin more than ${MAX_PINNED_CARDS} cards.`);
    }

    const record: CardRecord = {
      id: this.generateId(),
      content,
      topic: input.topic,
      icon: input.icon,
      pinned,
      updatedAt: new Date(nowMs).toISOString(),
      deleted: false,
      isDefault: false,
    };

    this.cards.set(record.id, record);
    this.enqueueOutbox(record);
    return record;
  }

  public editCard(
    id: string,
    patch: { content?: string; topic?: string; icon?: string; pinned?: boolean },
    nowMs = Date.now()
  ): CardRecord {
    const existing = this.cards.get(id);
    if (!existing || existing.deleted) {
      throw new Error(`Card not found: ${id}`);
    }
    if (existing.isDefault) {
      throw new Error('Default cards cannot be edited.');
    }

    const nextContent = patch.content !== undefined ? patch.content.trim() : existing.content;
    if (!nextContent || nextContent.length > MAX_CARD_CONTENT_LENGTH) {
      throw new Error(`Card content must be 1..${MAX_CARD_CONTENT_LENGTH} characters.`);
    }

    const nextPinned = patch.pinned !== undefined ? patch.pinned : existing.pinned;
    if (!existing.pinned && nextPinned && this.getPinnedCards().length >= MAX_PINNED_CARDS) {
      throw new Error(`Cannot pin more than ${MAX_PINNED_CARDS} cards.`);
    }

    const updated: CardRecord = {
      ...existing,
      content: nextContent,
      topic: patch.topic !== undefined ? patch.topic : existing.topic,
      icon: patch.icon !== undefined ? patch.icon : existing.icon,
      pinned: nextPinned,
      updatedAt: new Date(nowMs).toISOString(),
    };

    this.cards.set(id, updated);
    this.enqueueOutbox(updated);
    return updated;
  }

  /**
   * Toggle pin state on both personal and default cards (up to MAX_PINNED_CARDS)
   * without allowing content/topic edits or deletion of default cards.
   */
  public togglePin(id: string, nowMs = Date.now()): CardRecord {
    const existing = this.cards.get(id);
    if (!existing || existing.deleted) {
      throw new Error(`Card not found: ${id}`);
    }
    const nextPinned = !existing.pinned;
    if (nextPinned && this.getPinnedCards().length >= MAX_PINNED_CARDS) {
      throw new Error(`Cannot pin more than ${MAX_PINNED_CARDS} cards.`);
    }

    const updated: CardRecord = {
      ...existing,
      pinned: nextPinned,
      updatedAt: existing.isDefault ? existing.updatedAt : new Date(nowMs).toISOString(),
    };
    this.cards.set(id, updated);
    if (!existing.isDefault) {
      this.enqueueOutbox(updated);
    }
    return updated;
  }

  private pruneExpiredDeletes(nowMs: number): void {
    this.deleteStack = this.deleteStack.filter((batch) => nowMs <= batch.expiresAtMs);
  }

  public getPendingUndoInfo(nowMs = Date.now()): UndoDeleteInfo | null {
    this.pruneExpiredDeletes(nowMs);
    if (this.deleteStack.length === 0) return null;
    const top = this.deleteStack[this.deleteStack.length - 1];
    const totalPendingCards = this.deleteStack.reduce((sum, batch) => sum + batch.cards.length, 0);
    return {
      latestBatchCount: top.cards.length,
      remainingBatches: this.deleteStack.length,
      totalPendingCards,
      expiresAtMs: top.expiresAtMs,
    };
  }

  public clearUndoStack(): void {
    this.deleteStack = [];
  }

  public deleteCard(
    id: string,
    nowMs = Date.now(),
    undoWindowMs = UNDO_DELETE_WINDOW_MS
  ): CardRecord {
    const deleted = this.deleteCards([id], nowMs, undoWindowMs);
    return deleted[0];
  }

  /**
   * Soft-deletes one or more personal cards as an atomic undoable batch.
   * Sequential deletes stack so users can undo multiple single deletes in reverse order,
   * while batch deletes restore all selected cards in one tap.
   */
  public deleteCards(
    ids: readonly string[],
    nowMs = Date.now(),
    undoWindowMs = UNDO_DELETE_WINDOW_MS
  ): CardRecord[] {
    if (ids.length === 0) {
      return [];
    }
    const uniqueIds = [...new Set(ids)];
    const previousCards: CardRecord[] = [];
    for (const id of uniqueIds) {
      const existing = this.cards.get(id);
      if (!existing || existing.deleted) {
        throw new Error(`Card not found: ${id}`);
      }
      if (existing.isDefault) {
        throw new Error('Default cards cannot be deleted.');
      }
      previousCards.push({ ...existing });
    }

    this.pruneExpiredDeletes(nowMs);
    const expiresAtMs = nowMs + undoWindowMs;
    // Extend active stack items so rapid sequential deletes remain undoable in LIFO order.
    this.deleteStack = this.deleteStack.map((b) => ({
      ...b,
      expiresAtMs: Math.max(b.expiresAtMs, expiresAtMs),
    }));
    this.deleteStack.push({
      cards: previousCards,
      expiresAtMs,
    });

    const softDeletedList: CardRecord[] = [];
    for (const prev of previousCards) {
      const softDeleted: CardRecord = {
        ...prev,
        deleted: true,
        pinned: false,
        updatedAt: new Date(nowMs).toISOString(),
      };
      this.cards.set(prev.id, softDeleted);
      this.enqueueOutbox(softDeleted);
      softDeletedList.push(softDeleted);
    }
    return softDeletedList;
  }

  public undoLastDeleteBatch(nowMs = Date.now()): CardRecord[] {
    this.pruneExpiredDeletes(nowMs);
    const batch = this.deleteStack.pop();
    if (!batch) {
      return [];
    }

    const restoredList: CardRecord[] = [];
    for (const prev of batch.cards) {
      const canKeepPin =
        prev.pinned && this.getPinnedCards().length < MAX_PINNED_CARDS;
      const restored: CardRecord = {
        ...prev,
        deleted: false,
        pinned: canKeepPin,
        updatedAt: new Date(nowMs).toISOString(),
      };
      this.cards.set(restored.id, restored);
      this.enqueueOutbox(restored);
      restoredList.push(restored);
    }
    return restoredList;
  }

  public undoDelete(nowMs = Date.now()): CardRecord | null {
    const restored = this.undoLastDeleteBatch(nowMs);
    return restored.length > 0 ? restored[0] : null;
  }

  public setSyncEnabled(enabled: boolean): void {
    this.syncEnabled = enabled;
  }

  public getPendingOutboxCount(): number {
    return this.outbox.length;
  }

  public resetSyncCursor(): void {
    this.cursorSeq = 0;
  }

  public getAllPersonalCards(): CardRecord[] {
    return [...this.cards.values()].filter((c) => !c.isDefault);
  }

  /**
   * Queue all local personal cards for initial push (e.g. migrating Guest cards into an account).
   * Automatically upgrades any legacy non-UUID card id to a valid UUID so Spring Boot accepts it.
   */
  public enqueueAllPersonalCardsForSync(): void {
    if (!this.syncEnabled) return;
    const queuedIds = new Set(this.outbox.map((op) => op.id));
    for (const card of [...this.cards.values()]) {
      if (card.isDefault) continue;
      let normalized = card;
      if (!UUID_PATTERN.test(card.id)) {
        const nextId = this.generateId();
        this.cards.delete(card.id);
        normalized = { ...card, id: nextId };
        this.cards.set(nextId, normalized);
      }
      if (!queuedIds.has(normalized.id)) {
        this.enqueueOutbox(normalized);
        queuedIds.add(normalized.id);
      }
    }
  }

  /**
   * B-06: push outbox then pull remote cursor when online (disabled in Play offline build).
   */
  public async syncWithServer(transport: CardSyncTransport, pageLimit = 200): Promise<void> {
    if (!this.syncEnabled) {
      throw new Error('Cloud sync is disabled in this build.');
    }

    if (this.outbox.length > 0) {
      const batch = this.outbox.splice(0, this.outbox.length);
      try {
        const pushResp = await transport.pushOps(batch);
        for (const res of pushResp.results) {
          if (res.item) {
            this.upsertFromRemote(res.item);
          }
        }
      } catch (err) {
        // Restore failed batch at front of outbox so offline edits are never lost.
        this.outbox.unshift(...batch);
        throw err;
      }
    }

    while (true) {
      const page = await transport.pullSince(this.cursorSeq, pageLimit);
      for (const remote of page.items) {
        this.upsertFromRemote(remote);
      }
      if (page.nextCursor <= this.cursorSeq || page.items.length < pageLimit) {
        this.cursorSeq = Math.max(this.cursorSeq, page.nextCursor);
        break;
      }
      this.cursorSeq = page.nextCursor;
    }
  }

  /**
   * B-06: handle 3 explicit logout options when unsynced outbox items exist.
   */
  public async handleLogout(
    choice: LogoutSyncChoice,
    transport?: CardSyncTransport
  ): Promise<void> {
    if (choice === 'sync_then_logout') {
      if (!transport) {
        throw new Error('Transport required to sync before logout.');
      }
      await this.syncWithServer(transport);
      return;
    }
    if (choice === 'discard_unsynced') {
      this.outbox.length = 0;
      for (const [id, card] of [...this.cards.entries()]) {
        if (!card.isDefault) {
          this.cards.delete(id);
        }
      }
      this.cursorSeq = 0;
      return;
    }
    // 'keep_local': preserve local cards & outbox untouched on device.
  }

  private enqueueOutbox(card: CardRecord): void {
    if (!this.syncEnabled || card.isDefault) {
      return;
    }
    this.outbox.push({
      opId: this.generateId(),
      id: card.id,
      content: card.content,
      topic: card.topic,
      icon: card.icon,
      pinned: card.pinned,
      updatedAt: card.updatedAt,
      deleted: card.deleted,
    });
  }

  private upsertFromRemote(remote: NonNullable<RemoteSyncResponse['results'][number]['item']>): void {
    const existing = this.cards.get(remote.id);
    if (existing?.isDefault) {
      return;
    }
    this.cards.set(remote.id, {
      id: remote.id,
      content: remote.content,
      topic: remote.topic,
      icon: remote.icon,
      pinned: Boolean(remote.pinned),
      updatedAt: remote.updatedAt,
      deleted: remote.deleted,
      seq: remote.seq,
      isDefault: false,
    });
    if (typeof remote.seq === 'number' && remote.seq > this.cursorSeq) {
      this.cursorSeq = remote.seq;
    }
  }
}

