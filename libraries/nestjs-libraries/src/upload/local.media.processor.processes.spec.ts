import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { ChildProcess, execFileSync, fork, spawnSync } from 'child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
} from 'fs';
import { AddressInfo, createServer, Server } from 'net';
import { tmpdir } from 'os';
import { join } from 'path';
import { ioRedis } from '@gitroom/nestjs-libraries/redis/redis.service';
import { MediaService } from '@gitroom/nestjs-libraries/database/prisma/media/media.service';

// Real Node processes with real ffmpeg. They share the Redis that REDIS_URL
// points at, or else the in-memory one of this process, served over a socket.
const hasFfmpeg = (() => {
  try {
    return execFileSync('ffmpeg', ['-hide_banner', '-encoders'], {
      stdio: ['ignore', 'pipe', 'ignore'],
    })
      .toString()
      .includes('libx264');
  } catch {
    return false;
  }
})();

const root = mkdtempSync(join(tmpdir(), 'wok903-processes-'));
const uploads = join(root, 'uploads');
const temp = join(root, 'tmp');
const long = join(root, 'long.mov');

const reply = (value: any): string =>
  value === null || value === undefined
    ? '$-1\r\n'
    : Array.isArray(value)
    ? `*${value.length}\r\n${value.map(reply).join('')}`
    : typeof value === 'number'
    ? `:${value}\r\n`
    : `$${Buffer.byteLength(value)}\r\n${value}\r\n`;

const serveRedis = () =>
  createServer((socket) => {
    let input = '';
    let turn: Promise<unknown> = Promise.resolve();
    socket.on('error', () => undefined);
    socket.on('data', (chunk) => {
      input += chunk.toString('latin1');
      for (;;) {
        const command: string[] = [];
        const head = /^\*(\d+)\r\n/.exec(input);
        if (!head) return;
        let at = head[0].length;
        while (command.length < +head[1]) {
          const size = /^\$(\d+)\r\n/.exec(input.slice(at, at + 20));
          if (!size || input.length < at + size[0].length + +size[1] + 2) {
            return;
          }
          at += size[0].length;
          command.push(input.slice(at, at + +size[1]));
          at += +size[1] + 2;
        }
        input = input.slice(at);
        const [name, ...args] = command;
        turn = turn.then(async () => {
          const method = (ioRedis as any)[name.toLowerCase()];
          socket.write(
            name.toLowerCase() === 'info'
              ? reply('redis_version:7.2.0\r\nloading:0\r\n')
              : method
              ? reply(await method.apply(ioRedis, args))
              : `-ERR unknown command ${name}\r\n`
          );
        });
      }
    });
  });

let redis: Server;
let children: ChildProcess[] = [];

const startProcess = async () => {
  const child = fork(
    join(process.cwd(), 'node_modules/vite-node/vite-node.mjs'),
    [
      ...['--config', join(process.cwd(), 'vitest.config.ts')],
      join(__dirname, 'local.media.processor.child.ts'),
    ],
    {
      env: {
        ...process.env,
        REDIS_URL:
          process.env.REDIS_URL ||
          `redis://127.0.0.1:${(redis.address() as AddressInfo).port}`,
      },
      execArgv: [],
      stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
    }
  );
  children.push(child);
  await new Promise((resolve, reject) => {
    child.once('message', resolve);
    child.once('exit', reject);
  });
  let calls = 0;
  const ask = (method: string, arg: unknown) =>
    new Promise<any>((resolve, reject) => {
      const call = ++calls;
      const listen = (message: any) => {
        if (message.call !== call) return;
        child.off('message', listen);
        message.error
          ? reject(new Error(message.error))
          : resolve(message.value);
      };
      child.on('message', listen);
      child.send({ call, method, arg });
    });
  return {
    child,
    submit: (name: string) => {
      copyFileSync(long, join(uploads, `${name}.mov`));
      return ask('submit', {
        version: 1,
        type: 'video',
        reference: name,
        source: { url: `https://app.test/uploads/${name}.mov` },
        output: {
          url: `https://app.test/uploads/${name}.mp4`,
          content_type: 'video/mp4',
        },
        rules: {
          short_side_min: 1080,
          short_side_max: 1080,
          long_side_max: 1920,
          video: {
            profile: 'high',
            pixel_format: 'yuv420p',
            fps_max: 60,
            quality: 23,
            audio_bitrate_kbps: 128,
            audio_sample_rate: 48000,
          },
        },
      });
    },
    status: (name: string) => ask('status', name),
    cancel: (name: string) => ask('cancel', name),
  };
};

const encodes = () =>
  spawnSync('pgrep', ['-f', `ffmpeg .*${temp}/postiz-encode/`])
    .stdout.toString()
    .split('\n')
    .filter(Boolean);
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const until = async (ready: () => unknown, ms = 40_000) => {
  const deadline = Date.now() + ms;
  while (!(await ready())) {
    if (Date.now() > deadline) throw new Error('Waited for too long');
    await wait(100);
  }
};
const crash = async (child: ChildProcess) => {
  const gone = new Promise((resolve) => child.once('exit', resolve));
  child.kill('SIGKILL');
  await gone;
  // stands for the half a minute after which the lock of a dead process expires
  await ioRedis.pexpire('mediaEncodeLock', 1);
};

describe.skipIf(!hasFfmpeg)('LocalMediaProcessor in two processes', () => {
  beforeAll(async () => {
    mkdirSync(uploads);
    mkdirSync(temp);
    vi.stubEnv('FRONTEND_URL', 'https://app.test');
    vi.stubEnv('STORAGE_PROVIDER', 'local');
    vi.stubEnv('UPLOAD_DIRECTORY', uploads);
    vi.stubEnv('TMPDIR', temp);
    execFileSync('ffmpeg', [
      ...['-v', 'error', '-f', 'lavfi', '-i'],
      'testsrc2=size=1920x1080:rate=30:duration=20',
      ...['-c:v', 'libx264', '-preset', 'ultrafast', long],
    ]);
    redis = serveRedis();
    await new Promise<void>((resolve) =>
      redis.listen(0, '127.0.0.1', () => resolve())
    );
  }, 60_000);

  beforeEach(() => {
    children = [];
  });

  afterEach(async () => {
    // before anything is killed here: a leftover must not go unnoticed
    const left = encodes();
    children.forEach((child) => child.kill('SIGKILL'));
    spawnSync('pkill', ['-KILL', '-f', `${temp}/postiz-encode/`]);
    await ioRedis.del('mediaEncodeLock');
    await ioRedis.del('mediaJobs');
    expect(left).toEqual([]);
  });

  afterAll(() => {
    redis?.close();
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
  });

  it('answers for a job of the other process and encodes one at a time', async () => {
    const [one, two] = await Promise.all([startProcess(), startProcess()]);
    await one.submit('a');
    await two.submit('b');
    expect(await one.status('a')).toEqual({ status: 'pending' });
    await until(() => encodes().length);
    expect(await two.status('a')).toEqual({ status: 'pending' });

    let peak = 0;
    await until(async () => {
      const [a, b] = await Promise.all([two.status('a'), one.status('b')]);
      await two.status('b');
      peak = Math.max(peak, encodes().length);
      return [a, b].every(({ result }) => result?.status === 'completed');
    }, 90_000);
    expect(peak).toBe(1);
    expect(existsSync(join(uploads, 'a.mp4'))).toBe(true);
    expect(existsSync(join(uploads, 'b.mp4'))).toBe(true);
  }, 120_000);

  it('takes over the job of a process that died, once', async () => {
    const [one, two] = await Promise.all([startProcess(), startProcess()]);
    await one.submit('c');
    await one.status('c');
    await until(() => encodes().length);
    const [orphan] = encodes();
    await crash(one.child);

    expect(await two.status('c')).toEqual({ status: 'pending' });
    expect(existsSync(join(uploads, 'c.mov'))).toBe(true);
    // the ffmpeg left behind by the dead process makes way for the new one
    await until(async () => {
      await two.status('c');
      return encodes().length && !encodes().includes(orphan);
    });
    expect(encodes()).toHaveLength(1);

    const [second] = encodes();
    await crash(two.child);
    expect(encodes()).toEqual([second]);
    const three = await startProcess();
    await until(async () => (await three.status('c')).result);
    expect(await three.status('c')).toMatchObject({
      status: 'completed',
      result: { status: 'failed', failure: { code: 'INTERRUPTED' } },
    });
    // the job is over, and so is the ffmpeg of its last process
    expect(encodes()).toEqual([]);
  }, 120_000);

  it('stops the ffmpeg of a dead process when the upload is cancelled', async () => {
    const [one, two] = await Promise.all([startProcess(), startProcess()]);
    await one.submit('e');
    await one.status('e');
    await until(() => encodes().length);
    await crash(one.child);
    expect(encodes()).toHaveLength(1);
    await two.cancel('e');
    await until(() => !encodes().length, 1_500);
    expect(existsSync(join(uploads, 'e.mp4'))).toBe(false);
  }, 60_000);

  it('stops the ffmpeg of the other process when the upload is cancelled', async () => {
    const one = await startProcess();
    const row = {
      id: 'd',
      organizationId: 'org',
      name: 'd.mov',
      path: 'https://app.test/uploads/d.mov',
      status: 'processing',
      deleted: false,
    };
    const service = new MediaService(
      {
        getMediaById: () => ({ ...row }),
        getMediaStatus: () => ({ ...row }),
        finishProcessing: (_org: string, _id: string, { error }: any) =>
          Object.assign(row, { status: error ? 'failed' : 'ready' }),
        cancelProcessing: () => {
          Object.assign(row, { status: 'failed', deleted: true });
          return 'cancelled';
        },
      } as any,
      null as any,
      null as any,
      null as any,
      null as any
    );
    await one.submit('d');
    await one.status('d');
    await until(() => encodes().length);

    // this process did not start it, and still takes it for a running one
    expect(await service.checkProcessing('d', 'd')).toBe(false);
    expect(existsSync(join(uploads, 'd.mov'))).toBe(true);

    await service.cancelUpload('org', 'd');
    await until(() => !encodes().length, 5_000);
    await until(() => !readdirSync(join(temp, 'postiz-encode')).length);
    expect(row).toMatchObject({ status: 'failed', deleted: true });
    expect(existsSync(join(uploads, 'd.mov'))).toBe(false);
    expect(existsSync(join(uploads, 'd.mp4'))).toBe(false);
    // the workflow stops polling, and the next video can start
    expect(await service.checkProcessing('d', 'd')).toBe(true);
    await until(async () => !(await ioRedis.get('mediaEncodeLock')));
  }, 60_000);
});
