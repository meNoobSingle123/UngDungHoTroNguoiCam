import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  CardStore,
  createHermesSafeUuid,
  MAX_CARD_CONTENT_LENGTH,
  MAX_PINNED_CARDS,
  UNDO_DELETE_WINDOW_MS,
  type CardSyncTransport,
  type DefaultCardSeed,
  type OutboxOp,
} from '../../src/features/cards/cardStore.ts';
import {
  ApiHttpError,
  createApiSyncClient,
  mapDtoToFontLevel,
  mapFontLevelToDto,
} from '../../src/features/sync/cloudSyncClient.ts';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const defaultCards = JSON.parse(
  fs.readFileSync(path.join(ROOT_DIR, 'src/features/cards/defaultCards.json'), 'utf8')
) as DefaultCardSeed[];

describe('U-05 Cards store, default seeds, 5s undo, pin <= 8', () => {
  it('loads >= 30 default cards <= 140 chars and prevents editing/deleting defaults', () => {
    assert.ok(defaultCards.length >= 30, `Expected >= 30 default cards, got ${defaultCards.length}`);
    for (const c of defaultCards) {
      assert.ok(c.content.length > 0 && c.content.length <= MAX_CARD_CONTENT_LENGTH);
    }

    const store = new CardStore({ defaultCards, syncEnabled: false });
    assert.equal(store.listVisibleCards({ scope: 'all' }).length, defaultCards.length);
    assert.equal(store.listVisibleCards({ scope: 'mine' }).length, 0);
    assert.ok(store.listVisibleCards({ topic: 'Y tế' }).length >= 5);
    assert.ok(store.listVisibleCards({ query: 'bác sĩ' }).length >= 1);

    assert.throws(() => store.editCard(defaultCards[0].id, { content: 'Sửa' }), /cannot be edited/);
    assert.throws(() => store.deleteCard(defaultCards[0].id), /cannot be deleted/);
  });

  it('enforces <= 140 chars, <= 8 pinned cards, and 5-second undo window on soft delete', () => {
    let seqId = 0;
    const store = new CardStore({
      defaultCards,
      syncEnabled: true,
      generateId: () => `00000000-0000-4000-8000-${String(++seqId).padStart(12, '0')}`,
    });

    assert.throws(() => store.createCard({ content: 'a'.repeat(141) }), /1\.\.140/);

    for (let i = 0; i < MAX_PINNED_CARDS; i += 1) {
      store.createCard({ content: `Thẻ ghim ${i + 1}`, pinned: true }, 1000 + i);
    }
    assert.throws(() => store.createCard({ content: 'Thẻ ghim 9', pinned: true }), /more than 8/);

    const mine = store.createCard({ content: 'Tôi cần giúp', topic: 'Y tế' }, 2000);
    store.deleteCard(mine.id, 3000);
    assert.equal(store.listVisibleCards({ query: 'Tôi cần giúp' }).length, 0);

    // Undo within 5000ms succeeds
    const restored = store.undoDelete(3000 + UNDO_DELETE_WINDOW_MS);
    assert.ok(restored);
    assert.equal(store.listVisibleCards({ query: 'Tôi cần giúp' }).length, 1);

    // Undo after 5000ms fails
    store.deleteCard(mine.id, 10000);
    assert.equal(store.undoDelete(10000 + UNDO_DELETE_WINDOW_MS + 1), null);
  });

  it('creates cards cleanly when globalThis.crypto is undefined (Android Hermes parity)', () => {
    const originalCrypto = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
    Object.defineProperty(globalThis, 'crypto', {
      value: undefined,
      configurable: true,
      writable: true,
    });
    try {
      const id = createHermesSafeUuid();
      assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
      const store = new CardStore({ defaultCards, syncEnabled: false });
      const created = store.createCard({ content: 'Tôi cần giúp đỡ', topic: 'Y tế' }, 1000);
      assert.match(created.id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
      assert.equal(store.listVisibleCards({ scope: 'mine' }).length, 1);
    } finally {
      if (originalCrypto) {
        Object.defineProperty(globalThis, 'crypto', originalCrypto);
      }
    }
  });

  it('allows pinning and restoring default cards up to 8 while keeping default content immutable', () => {
    const store = new CardStore({ defaultCards, syncEnabled: false });
    const firstDefault = defaultCards[0];
    const pinned = store.togglePin(firstDefault.id);
    assert.equal(pinned.pinned, true);
    assert.equal(pinned.isDefault, true);
    assert.equal(store.getPinnedCards().some((c) => c.id === firstDefault.id), true);

    // Hydrating persisted pinned state restores default pin without altering default content
    const restoredStore = new CardStore({ defaultCards, syncEnabled: false });
    restoredStore.hydratePersonalCards([{ ...pinned, content: 'Tampered content' }]);
    const restoredDefault = restoredStore.getPinnedCards().find((c) => c.id === firstDefault.id);
    assert.ok(restoredDefault);
    assert.equal(restoredDefault.content, firstDefault.content);
    assert.equal(restoredDefault.pinned, true);
  });

  it('supports LIFO sequential single-card undo AND atomic multi-card batch undo with auto-expiry', () => {
    const store = new CardStore({ defaultCards, syncEnabled: false });
    const c1 = store.createCard({ content: 'Thẻ 1' }, 1000);
    const c2 = store.createCard({ content: 'Thẻ 2' }, 1001);
    const c3 = store.createCard({ content: 'Thẻ 3' }, 1002);

    // Case 1: Delete one-by-one (c1 then c2) -> LIFO undo restores c2 first, then c1!
    store.deleteCard(c1.id, 2000, 6000);
    store.deleteCard(c2.id, 2500, 6000);
    assert.equal(store.listVisibleCards({ scope: 'mine' }).length, 1);
    assert.equal(store.getPendingUndoInfo(2600)?.remainingBatches, 2);

    const firstRestored = store.undoLastDeleteBatch(3000);
    assert.equal(firstRestored.map((c) => c.id).join(','), c2.id);
    assert.equal(store.getPendingUndoInfo(3000)?.remainingBatches, 1);

    const secondRestored = store.undoLastDeleteBatch(3100);
    assert.equal(secondRestored.map((c) => c.id).join(','), c1.id);
    assert.equal(store.listVisibleCards({ scope: 'mine' }).length, 3);

    // Case 2: Delete multiple cards at once -> 1 undo restores ALL 3 cards
    store.deleteCards([c1.id, c2.id, c3.id], 5000, 6000);
    assert.equal(store.listVisibleCards({ scope: 'mine' }).length, 0);
    assert.equal(store.getPendingUndoInfo(5100)?.latestBatchCount, 3);

    const batchRestored = store.undoLastDeleteBatch(6000);
    assert.equal(batchRestored.length, 3);
    assert.equal(store.listVisibleCards({ scope: 'mine' }).length, 3);

    // Case 3: Auto-expires cleanly after 6000ms window
    store.deleteCard(c3.id, 10000, 6000);
    assert.equal(store.getPendingUndoInfo(16001), null);
    assert.equal(store.undoLastDeleteBatch(16001).length, 0);
  });
});

describe('B-06 Offline outbox push-then-pull sync & 3 logout options', () => {
  it('pushes outbox ops then pulls pages, and handles 3 logout choices', async () => {
    let idCounter = 0;
    const store = new CardStore({
      defaultCards,
      syncEnabled: true,
      generateId: () => `11111111-1111-4111-8111-${String(++idCounter).padStart(12, '0')}`,
    });

    const card = store.createCard({ content: 'Xin chào bác sĩ', topic: 'Y tế' }, 5000);
    assert.equal(store.getOutbox().length, 1);

    const pushedOps: OutboxOp[] = [];
    const transport: CardSyncTransport = {
      async pushOps(ops) {
        pushedOps.push(...ops);
        return {
          results: ops.map((op) => ({
            opId: op.opId,
            status: 'APPLIED',
            item: { ...op, seq: 10 },
          })),
        };
      },
      async pullSince(sinceSeq) {
        if (sinceSeq >= 10) {
          return {
            items: [
              {
                id: '22222222-2222-4222-8222-000000000099',
                content: 'Thẻ từ thiết bị khác',
                topic: 'Đi lại',
                pinned: false,
                updatedAt: '2026-11-10T10:00:00Z',
                deleted: false,
                seq: 11,
              },
            ],
            nextCursor: 11,
          };
        }
        return { items: [], nextCursor: sinceSeq };
      },
    };

    await store.syncWithServer(transport);
    assert.equal(pushedOps.length, 1);
    assert.equal(store.getOutbox().length, 0);
    assert.equal(store.getCursorSeq(), 11);
    assert.equal(store.listVisibleCards({ query: 'thiết bị khác' }).length, 1);

    // 1) keep_local retains personal cards & outbox
    store.editCard(card.id, { content: 'Chưa đồng bộ' }, 6000);
    await store.handleLogout('keep_local');
    assert.equal(store.getOutbox().length, 1);
    assert.equal(store.listVisibleCards({ scope: 'mine' }).length, 2);

    // 2) sync_then_logout pushes before exit
    await store.handleLogout('sync_then_logout', transport);
    assert.equal(store.getOutbox().length, 0);

    // 3) discard_unsynced wipes personal cards & outbox while keeping defaults
    store.createCard({ content: 'Sẽ bị xóa khi thoát' }, 7000);
    await store.handleLogout('discard_unsynced');
    assert.equal(store.getOutbox().length, 0);
    assert.equal(store.listVisibleCards({ scope: 'mine' }).length, 0);
    assert.equal(store.listVisibleCards({ scope: 'all' }).length, defaultCards.length);
  });

  it('blocks sync when syncEnabled=false (Play offline release mode)', async () => {
    const store = new CardStore({ defaultCards, syncEnabled: false });
    store.createCard({ content: 'Chỉ lưu máy' }, 1000);
    assert.equal(store.getOutbox().length, 0);
    await assert.rejects(
      () =>
        store.syncWithServer({
          async pushOps() {
            return { results: [] };
          },
          async pullSince(s) {
            return { items: [], nextCursor: s };
          },
        }),
      /disabled/
    );
  });
});

describe('Enterprise CI & CODEOWNERS governance', () => {
  it('defines CODEOWNERS for recognizer-contract & openapi.yaml and CI workflow', () => {
    const codeowners = fs.readFileSync(path.join(ROOT_DIR, '.github/CODEOWNERS'), 'utf8');
    const ci = fs.readFileSync(path.join(ROOT_DIR, '.github/workflows/ci.yml'), 'utf8');

    assert.match(codeowners, /\/packages\/recognizer-contract\//);
    assert.match(codeowners, /\/docs\/api\/openapi\.yaml/);
    assert.match(ci, /npm test/);
    assert.match(ci, /npm run check:release-bundle/);
    assert.match(ci, /\.\/mvnw -B verify/);
  });
});

describe('OpenAPI sync client & Settings DTO mapping', () => {
  it('sends Firebase Bearer token, maps SettingsDto with dominantHand, handles DELETE /v1/me & ProblemDetail', async () => {
    const calls: Array<{ url: string; method: string; auth?: string; body?: unknown }> = [];
    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      const headers = (init?.headers ?? {}) as Record<string, string>;
      calls.push({
        url,
        method: init?.method ?? 'GET',
        auth: headers.Authorization,
        body: init?.body ? JSON.parse(String(init.body)) : undefined,
      });

      if (url.endsWith('/v1/me') && init?.method === 'DELETE') {
        return new Response(null, { status: 204 });
      }
      if (url.endsWith('/v1/settings') && (!init?.method || init.method === 'GET')) {
        return new Response(
          JSON.stringify({ fontLevel: 2, highContrast: true, speechRate: 1.25, dominantHand: 'left' }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.endsWith('/v1/cards/sync')) {
        return new Response(
          JSON.stringify({ title: 'Forbidden', detail: 'Token hết hạn' }),
          { status: 403, headers: { 'Content-Type': 'application/problem+json' } }
        );
      }
      return new Response(JSON.stringify({}), { status: 200 });
    };

    const client = createApiSyncClient({
      baseUrl: 'https://api.example.com/',
      getIdToken: async () => 'firebase-jwt-token',
      fetchImpl: mockFetch,
    });

    assert.equal(mapFontLevelToDto('large'), 2);
    assert.equal(mapDtoToFontLevel(2), 'large');

    const remoteSettings = await client.getSettings();
    assert.equal(remoteSettings.dominantHand, 'left');
    assert.equal(calls[0].auth, 'Bearer firebase-jwt-token');

    await client.deleteMe();
    assert.equal(calls[1].method, 'DELETE');
    assert.equal(calls[1].url, 'https://api.example.com/v1/me');

    await assert.rejects(
      () => client.pushOps([]),
      (err: unknown) => err instanceof ApiHttpError && err.status === 403 && err.detail === 'Token hết hạn'
    );
  });
});

