import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { multipart } = vi.hoisted(() => ({ multipart: vi.fn() }));
vi.mock(
  '@gitroom/nestjs-libraries/integrations/social/telegram.rich.api',
  async (importOriginal) => ({
    ...(await importOriginal<object>()),
    callTelegramApiMultipart: multipart,
  })
);

import { startObjectStorage } from '@gitroom/helpers/utils/object.storage.test.server';
import { SocialAbstract } from '../social.abstract';
import { TelegramProvider } from './telegram.provider';

const KEY = `2027/01/02/${'0f'.repeat(16)}.jpg`;
const URL_OF_KEY = `https://app.example.test/uploads/${KEY}`;

class Probe extends SocialAbstract {
  identifier = 'probe';
  chunk = () => this.mediaChunk(URL_OF_KEY, 0, 2, this.identifier);
  buffer = () => this.readOrFetch(URL_OF_KEY);
  size = () => this.mediaSize(URL_OF_KEY, this.identifier);
}

describe('publishing a file that is only in the object storage', () => {
  let uploads: string;
  let storage: Awaited<ReturnType<typeof startObjectStorage>>;
  beforeEach(async () => {
    uploads = mkdtempSync(join(tmpdir(), 'postiz-publication-'));
    storage = await startObjectStorage();
    storage.configure();
    storage.put(KEY, 'picture');
    vi.stubEnv('UPLOAD_DIRECTORY', uploads);
    vi.stubEnv('FRONTEND_URL', 'https://app.example.test');
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    await storage.stop();
    rmSync(uploads, { recursive: true, force: true });
  });
  // answers the first GET requests with an error
  const refuse = (times: number) => {
    let left = times;
    storage.state.intercept = (req, res) => {
      if (req.method !== 'GET' || !left) return false;
      left--;
      res.writeHead(500).end();
      return true;
    };
  };
  const reads = () =>
    storage.requests.filter(({ method }) => method === 'GET').length;

  it.each(['chunk', 'buffer'] as const)(
    'reads a %s once more when the storage fails in the middle of a post',
    async (read) => {
      refuse(1);
      const body = await new Probe()[read]();
      expect(body.toString()).toBe(read === 'chunk' ? 'pic' : 'picture');
      expect(reads()).toBe(2);
    }
  );

  it.each(['chunk', 'buffer'] as const)(
    'fails the post when the storage refuses a %s twice',
    async (read) => {
      refuse(5);
      // the activity ends the post: only it knows what was sent already
      await expect(new Probe()[read]()).rejects.toMatchObject({
        code: 'OBJECT_STORAGE_UNAVAILABLE',
      });
      expect(reads()).toBe(2);
    }
  );

  it('asks for the size once more, and only once', async () => {
    let refusals = 1;
    storage.state.intercept = (_req, res) => {
      if (!refusals) return false;
      refusals--;
      res.writeHead(503).end();
      return true;
    };
    await expect(new Probe().size()).resolves.toBe(7);
    expect(storage.requests).toHaveLength(2);
    refusals = 5;
    storage.requests.length = 0;
    await expect(new Probe().size()).rejects.toMatchObject({
      code: 'OBJECT_STORAGE_UNAVAILABLE',
    });
    expect(storage.requests).toHaveLength(2);
  });

  it('sends it to Telegram as a file, not as a link', async () => {
    vi.stubEnv('TELEGRAM_TOKEN', 'test-token');
    multipart.mockResolvedValue({ message_id: 78 });
    const provider = new TelegramProvider({
      getChat: vi.fn().mockResolvedValue({ id: -1001 }),
    } as any);
    await provider.post('channel', '-1001', [
      {
        id: 'post-1',
        message: '<p>Body</p>',
        settings: {},
        media: [{ id: 'own', type: 'image', path: URL_OF_KEY }],
      } as any,
    ]);
    const [, method, fields, files] = multipart.mock.calls[0];
    expect(method).toBe('sendRichMessage');
    expect(JSON.parse(fields.rich_message).media).toEqual([
      { id: 'p0', media: { type: 'photo', media: 'attach://p0' } },
    ]);
    expect(files).toEqual([
      expect.objectContaining({ data: Buffer.from('picture') }),
    ]);
  });
});
