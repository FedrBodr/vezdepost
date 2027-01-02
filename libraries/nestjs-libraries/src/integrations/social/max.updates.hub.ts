import { MaxError, type Bot } from '@maxhub/max-bot-api';
import type { KeyValueStore } from '@gitroom/nestjs-libraries/integrations/social/telegram.kv.store';

const LOCK_KEY = 'max:updates:lock';
const MARKER_KEY = 'max:updates:marker';
const LOCK_TTL_MS = 10_000;
// Shorter than the lock: the SDK fetch has no timeout of its own, and a
// second reader must not start while the first one is still waiting.
const REQUEST_TIMEOUT_MS = 8_000;
// The SDK drops zero parameters, and without a timeout MAX holds the request
// for 30 seconds.
const LONG_POLL_SECONDS = 1;
const UPDATES_LIMIT = 1_000;
// As long as the login state the nonce belongs to.
const INDEX_TTL_MS = 60 * 60 * 1_000;

const key = (kind: 'chat' | 'dialog', nonce: string) =>
  `max:updates:${kind}:${nonce}`;

export type MaxConnectionCommand = {
  /** The group or channel the command was posted in. */
  chatId?: number;
  /** The command was sent to the bot itself, which can not be connected. */
  sentToDialog: boolean;
};

type MaxMessageUpdate = {
  message?: {
    body?: { text?: string | null } | null;
    recipient?: { chat_id?: number | null; chat_type?: string } | null;
  } | null;
};

export const parseMaxConnectionMessage = (text?: string | null) => {
  const match = text?.match(/^\/connect ([A-Za-z0-9_-]{1,64})\s*$/);
  return match ? { nonce: match[1] } : null;
};

/**
 * Single reader of the channel bot's update queue, the MAX counterpart of
 * TelegramUpdatesHub. Commands are indexed in the shared store so concurrent
 * connection wizards never consume each other's events. The MAX assistant is
 * a separate bot with its own queue and poller.
 */
export class MaxUpdatesHub {
  constructor(
    private readonly bot: Pick<Bot['api'], 'getUpdates'>,
    private readonly store: KeyValueStore
  ) {}

  async poll(): Promise<void> {
    const locked = await this.store.set(LOCK_KEY, '1', 'PX', LOCK_TTL_MS, 'NX');
    if (locked !== 'OK') {
      return;
    }
    try {
      const marker = await this.store.get(MARKER_KEY);
      const { updates, marker: nextMarker } = await this.read(marker);
      for (const update of updates || []) {
        await this.index(update as MaxMessageUpdate);
      }
      if (typeof nextMarker === 'number') {
        await this.store.set(MARKER_KEY, String(nextMarker));
      }
    } finally {
      await this.store.del(LOCK_KEY);
    }
  }

  async findConnectionCommand(nonce: string): Promise<MaxConnectionCommand> {
    const chatId = await this.store.get(key('chat', nonce));
    if (chatId) {
      return { chatId: Number(chatId), sentToDialog: false };
    }
    return { sentToDialog: !!(await this.store.get(key('dialog', nonce))) };
  }

  private async read(marker?: string | null) {
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        this.bot.getUpdates(['message_created'], {
          timeout: LONG_POLL_SECONDS,
          limit: UPDATES_LIMIT,
          ...(marker ? { marker: Number(marker) } : {}),
        }),
        new Promise<never>((_, reject) => {
          timeout = setTimeout(
            () => reject(new Error('MAX updates request timed out')),
            REQUEST_TIMEOUT_MS
          );
        }),
      ]);
    } catch (error) {
      // A marker MAX no longer accepts would break every connection for good.
      if (marker && error instanceof MaxError && error.status === 400) {
        await this.store.del(MARKER_KEY);
      }
      throw error;
    } finally {
      clearTimeout(timeout);
    }
  }

  private async index({ message }: MaxMessageUpdate) {
    const command = parseMaxConnectionMessage(message?.body?.text);
    const chatId = message?.recipient?.chat_id;
    if (!command || typeof chatId !== 'number') {
      return;
    }
    await this.store.set(
      key(
        message?.recipient?.chat_type === 'dialog' ? 'dialog' : 'chat',
        command.nonce
      ),
      String(chatId),
      'PX',
      INDEX_TTL_MS
    );
  }
}
