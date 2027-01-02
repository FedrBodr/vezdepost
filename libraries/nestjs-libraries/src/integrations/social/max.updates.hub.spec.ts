import { afterEach, describe, expect, it, vi } from 'vitest';
import { MaxError } from '@maxhub/max-bot-api';
import { MemoryKeyValueStore } from './telegram.kv.store';
import { MaxUpdatesHub } from './max.updates.hub';

const command = (nonce: string, chatId: number, chatType = 'channel') => ({
  update_type: 'message_created',
  message: {
    body: { text: `/connect ${nonce}` },
    recipient: { chat_id: chatId, chat_type: chatType },
  },
});

const bot = (...batches: { updates: unknown[]; marker?: number }[]) => {
  const getUpdates = vi.fn();
  batches.forEach((batch) => getUpdates.mockResolvedValueOnce(batch));
  getUpdates.mockResolvedValue({ updates: [] });
  return { getUpdates };
};

const extraOf = (client: ReturnType<typeof bot>, call: number) =>
  client.getUpdates.mock.calls[call][1];

describe('MaxUpdatesHub', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('continues from the marker of the previous answer, whoever reads', async () => {
    const store = new MemoryKeyValueStore();
    const client = bot({ updates: [], marker: 77 }, { updates: [] });

    await new MaxUpdatesHub(client as any, store).poll();
    await new MaxUpdatesHub(client as any, store).poll();
    await new MaxUpdatesHub(client as any, store).poll();

    expect(client.getUpdates.mock.calls[0][0]).toEqual(['message_created']);
    expect(extraOf(client, 0)).not.toHaveProperty('marker');
    expect(extraOf(client, 1)).toMatchObject({ marker: 77 });
    // an answer without a marker does not lose the place
    expect(extraOf(client, 2)).toMatchObject({ marker: 77 });
  });

  it('asks for a short wait, because the SDK drops a zero timeout', async () => {
    const client = bot();
    await new MaxUpdatesHub(client as any, new MemoryKeyValueStore()).poll();
    expect(extraOf(client, 0).timeout).toBe(1);
  });

  it('keeps the command of every connection from one read', async () => {
    const store = new MemoryKeyValueStore();
    const hub = new MaxUpdatesHub(
      bot({
        updates: [command('first', 1), command('second', 2, 'chat')],
        marker: 5,
      }) as any,
      store
    );

    await hub.poll();

    await expect(hub.findConnectionCommand('first')).resolves.toEqual({
      chatId: 1,
      sentToDialog: false,
    });
    await expect(hub.findConnectionCommand('second')).resolves.toEqual({
      chatId: 2,
      sentToDialog: false,
    });
    await expect(hub.findConnectionCommand('firs')).resolves.toEqual({
      sentToDialog: false,
    });
  });

  it.each([
    ['before', [command('abc', 9, 'dialog'), command('abc', 1)]],
    ['after', [command('abc', 1), command('abc', 9, 'dialog')]],
  ])(
    'prefers the channel when the command came to the bot %s it',
    async (_order, updates) => {
      const hub = new MaxUpdatesHub(
        bot({ updates, marker: 5 }) as any,
        new MemoryKeyValueStore()
      );
      await hub.poll();
      await expect(hub.findConnectionCommand('abc')).resolves.toMatchObject({
        chatId: 1,
      });
    }
  );

  it('remembers that the command came only to the bot', async () => {
    const hub = new MaxUpdatesHub(
      bot({ updates: [command('abc', 9, 'dialog')], marker: 5 }) as any,
      new MemoryKeyValueStore()
    );
    await hub.poll();
    await expect(hub.findConnectionCommand('abc')).resolves.toEqual({
      sentToDialog: true,
    });
  });

  it('skips updates without a chat or a text', async () => {
    const hub = new MaxUpdatesHub(
      bot({
        updates: [
          {},
          { message: null },
          { message: { body: { text: null }, recipient: { chat_id: 1 } } },
          { message: { body: { text: '/connect abc' }, recipient: {} } },
        ],
        marker: 5,
      }) as any,
      new MemoryKeyValueStore()
    );
    await hub.poll();
    await expect(hub.findConnectionCommand('abc')).resolves.toEqual({
      sentToDialog: false,
    });
  });

  it('does not read while another reader holds the lock', async () => {
    const store = new MemoryKeyValueStore();
    await store.set('max:updates:lock', 'other', 'PX', 10_000, 'NX');
    const client = bot();
    await new MaxUpdatesHub(client as any, store).poll();
    expect(client.getUpdates).not.toHaveBeenCalled();
  });

  it('releases the lock and keeps the place when MAX fails', async () => {
    const store = new MemoryKeyValueStore();
    const client = bot({ updates: [], marker: 77 });
    const hub = new MaxUpdatesHub(client as any, store);
    await hub.poll();
    client.getUpdates.mockRejectedValueOnce(new Error('down'));

    await expect(hub.poll()).rejects.toThrow('down');
    await hub.poll();
    expect(extraOf(client, 2)).toMatchObject({ marker: 77 });
  });

  it('starts over when MAX refuses the saved marker', async () => {
    const store = new MemoryKeyValueStore();
    const client = bot({ updates: [], marker: 77 });
    const hub = new MaxUpdatesHub(client as any, store);
    await hub.poll();
    client.getUpdates.mockRejectedValueOnce(
      new MaxError(400, { code: 'proto.payload', message: 'marker' })
    );

    await expect(hub.poll()).rejects.toThrow('marker');
    await hub.poll();
    expect(extraOf(client, 2)).not.toHaveProperty('marker');
  });

  it('gives up on a hung request before the lock expires', async () => {
    vi.useFakeTimers();
    const store = new MemoryKeyValueStore();
    const client = { getUpdates: vi.fn(() => new Promise(() => undefined)) };
    const result = expect(
      new MaxUpdatesHub(client as any, store).poll()
    ).rejects.toThrow('timed out');
    await vi.advanceTimersByTimeAsync(9_000);
    await result;
    await expect(store.get('max:updates:lock')).resolves.toBeNull();
  });
});
