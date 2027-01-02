import { execFile } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { RootController } from '@gitroom/backend/api/routes/root.controller';

const TOKEN = '123456:uptimeWatchdogSecretToken0000';
const ALIVE = { status: 200, body: new RootController().getRoot() };
const workflow = readFileSync(
  join(process.cwd(), '.github/workflows/vezdepost-uptime-watchdog.yml'),
  'utf8'
);

type Answer = { status: number; body: string; cut?: boolean };
type Message = { token: string; chat: string; text: string };

let dir: string;
let servers: Server[];
let site: string;
let telegram: string;
/** Answers of the site by path; a list is consumed, its last item repeats. */
let answers: Record<string, Answer[]>;
let hits: string[];
let messages: Message[];
/** Telegram status by chat id, 200 when absent. */
let refused: Record<string, number>;

const listen = async (server: Server) => {
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  servers.push(server);
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
};

const run = (env: Record<string, string> = {}) =>
  new Promise<{ code: number; log: string; argv: string }>((done) => {
    execFile(
      'bash',
      [join(process.cwd(), 'deploy/uptime-watchdog.sh')],
      {
        env: {
          PATH: `${dir}:${process.env.PATH}`,
          APP_URL: `${site}/app`,
          SITE_URL: `${site}/landing`,
          TELEGRAM_API_URL: telegram,
          RETRY_PAUSE_SECONDS: '0',
          ...env,
        },
      },
      (error, stdout, stderr) =>
        done({
          code: error ? Number(error.code) : 0,
          log: stdout + stderr,
          argv: existsSync(join(dir, 'argv.log'))
            ? readFileSync(join(dir, 'argv.log'), 'utf8')
            : '',
        })
    );
  });

const secrets = { TG_TOKEN: TOKEN, TG_CHAT: '111111,-100222222' };

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'uptime-watchdog-'));
  servers = [];
  hits = [];
  messages = [];
  refused = {};
  answers = {
    '/app/': [{ status: 200, body: 'page' }],
    '/app/api/': [ALIVE],
    '/landing/': [{ status: 200, body: 'page' }],
  };
  // the real curl, with its arguments written down
  writeFileSync(
    join(dir, 'curl'),
    `#!/bin/sh\nprintf '%s\\n' "$*" >> "${dir}/argv.log"\nPATH="\${PATH#*:}"\nexec curl "$@"\n`
  );
  chmodSync(join(dir, 'curl'), 0o755);

  site = await listen(
    createServer((req, res) => {
      hits.push(req.url!);
      const list = answers[req.url!] ?? [{ status: 404, body: '' }];
      const { status, body, cut } = list.length > 1 ? list.shift()! : list[0];
      if (cut) {
        res.writeHead(status, { 'content-length': body.length + 1 });
        res.write(body, () => res.destroy());
        return;
      }
      res.writeHead(status).end(body);
    })
  );
  telegram = await listen(
    createServer((req, res) => {
      let body = '';
      req.on('data', (chunk) => (body += chunk));
      req.on('end', () => {
        const form = new URLSearchParams(body);
        const chat = form.get('chat_id')!;
        messages.push({
          token: req.url!.replace(/^\/bot|\/sendMessage$/g, ''),
          chat,
          text: form.get('text')!,
        });
        res.writeHead(refused[chat] ?? 200).end('{}');
      });
    })
  );
});

afterEach(() => {
  servers.forEach((server) => server.close());
  rmSync(dir, { recursive: true, force: true });
});

describe('off-box uptime watchdog: probes', () => {
  it('is silent while the pages and the API answer', async () => {
    const { code } = await run(secrets);

    expect(code).toBe(0);
    expect(hits.sort()).toEqual(['/app/', '/app/api/', '/landing/']);
    expect(messages).toEqual([]);
  });

  it.each([
    ['nginx answers 502 for a stopped backend', { status: 502, body: '' }],
    ['another page answers instead of the API', { status: 200, body: 'page' }],
    ['the API address is gone', { status: 404, body: ALIVE.body }],
  ])('alerts every chat once when %s', async (_, answer) => {
    answers['/app/api/'] = [answer];
    const { code } = await run(secrets);

    expect(code).toBe(1);
    expect(messages.map(({ chat }) => chat)).toEqual(['111111', '-100222222']);
    expect(messages[0].token).toBe(TOKEN);
    expect(messages[0].text).toContain('[vezdepost][off-box]');
    expect(messages[0].text).toContain(`/app/api/ -> HTTP ${answer.status}`);
    expect(messages[0].text).not.toContain('/landing/');
  });

  it('puts everything that is down into one message', async () => {
    const { code } = await run({
      TG_TOKEN: TOKEN,
      TG_CHAT: '111111',
      APP_URL: 'http://127.0.0.1:1',
      SITE_URL: 'http://127.0.0.1:1/landing',
    });

    expect(code).toBe(1);
    expect(messages).toHaveLength(1);
    expect(messages[0].text.match(/-> HTTP 000(?!0)/g)).toHaveLength(3);
  });

  it('forgives an address that answers on the third try', async () => {
    const down = { status: 502, body: '' };
    answers['/app/api/'] = [down, down, ALIVE];
    const { code } = await run(secrets);

    expect(code).toBe(0);
    expect(hits.filter((url) => url === '/app/api/')).toHaveLength(3);
    expect(hits.filter((url) => url === '/landing/')).toHaveLength(1);
    expect(messages).toEqual([]);
  });

  it('keeps 4xx of a page acceptable, as before', async () => {
    answers['/landing/'] = [{ status: 403, body: '' }];
    expect((await run(secrets)).code).toBe(0);
  });

  it('counts an answer cut in the middle as no answer', async () => {
    answers['/landing/'] = [{ status: 200, body: 'page', cut: true }];
    expect((await run(secrets)).code).toBe(1);
    expect(messages[0].text).toContain('/landing/ -> HTTP 000');
  });

  it('works without secrets: green when up, red and silent when down', async () => {
    const scheduled = { TG_TOKEN: '', TG_CHAT: '', TEST_MESSAGE: '' };
    expect((await run(scheduled)).code).toBe(0);

    answers['/app/'] = [{ status: 500, body: '' }];
    const { code, log } = await run(scheduled);
    expect(code).toBe(1);
    expect(log).toContain('ALERT');
    expect(log).toContain('nobody is notified');
    expect(messages).toEqual([]);
  });

  it('says in the log that the chat list is unusable', async () => {
    answers['/app/'] = [{ status: 500, body: '' }];
    const { code, log } = await run({ ...secrets, TG_CHAT: '111111;222222' });

    expect(code).toBe(1);
    expect(log).toContain('not a numeric chat id');
    expect(log).toContain('nobody is notified');
    expect(log).not.toContain('111111');
  });
});

describe('off-box uptime watchdog: test message', () => {
  const test = { ...secrets, TEST_MESSAGE: 'true' };

  it('reaches each distinct chat once and probes nothing', async () => {
    const { code } = await run({ ...test, TG_CHAT: ' 111111, ,222222,111111' });

    expect(code).toBe(0);
    expect(messages.map(({ chat }) => chat)).toEqual(['111111', '222222']);
    expect(messages[0].text).toContain('test message');
    expect(hits).toEqual([]);
  });

  it('fails when one chat is refused, and still writes to the rest', async () => {
    refused['111111'] = 400;
    const { code, log } = await run(test);

    expect(code).toBe(1);
    expect(messages).toHaveLength(2);
    expect(log).toContain('recipient 1 of 2: NOT delivered (HTTP 400)');
    expect(log).toContain('recipient 2 of 2: delivered');
  });

  it('fails when Telegram is unreachable', async () => {
    const { code } = await run({
      ...test,
      TELEGRAM_API_URL: 'http://127.0.0.1:1',
    });
    expect(code).toBe(1);
  });

  it('fails on a malformed chat id instead of dropping it', async () => {
    const { code, log } = await run({ ...test, TG_CHAT: '111111,@someone' });

    expect(code).toBe(1);
    expect(messages.map(({ chat }) => chat)).toEqual(['111111']);
    expect(log).not.toContain('someone');
  });

  it.each([{ TG_TOKEN: '' }, { TG_CHAT: '' }, { TG_CHAT: ' , ' }])(
    'fails when a secret is missing: %o',
    async (missing) => {
      expect((await run({ ...test, ...missing })).code).toBe(1);
      expect(messages).toEqual([]);
    }
  );
});

describe('off-box uptime watchdog: secrets and workflow', () => {
  it('keeps the token and the chat ids out of the log, the token out of argv', async () => {
    refused['111111'] = 403;
    answers['/app/api/'] = [{ status: 502, body: '' }];
    for (const env of [secrets, { ...secrets, TEST_MESSAGE: 'true' }]) {
      const { log, argv } = await run(env);
      expect(log).not.toContain(TOKEN);
      expect(log).not.toMatch(/111111|222222/);
      expect(argv).toContain('chat_id=111111');
      expect(argv).not.toContain(TOKEN);
    }
    expect(messages).toHaveLength(4);
  });

  it('runs the script with the secrets and a manual test input', () => {
    // without the checkout there is no script to run
    expect(workflow).toMatch(
      /uses: actions\/checkout@v4\n\s+with:\n\s+sparse-checkout: deploy\n[\s\S]*run: bash deploy\/uptime-watchdog\.sh/
    );
    expect(workflow).toContain("- cron: '*/10 * * * *'");
    expect(workflow).toMatch(
      /workflow_dispatch:\n\s+inputs:\n\s+test_message:[\s\S]*?type: boolean\n\s+default: false/
    );
    expect(workflow).toContain('TEST_MESSAGE: ${{ inputs.test_message }}');
    expect(workflow).toContain('TG_TOKEN: ${{ secrets.TELEGRAM_BOT_TOKEN }}');
    expect(workflow).toContain(
      'TG_CHAT: ${{ secrets.TELEGRAM_ALERT_CHAT_ID }}'
    );
  });
});
