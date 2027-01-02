import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { execFileSync } from 'child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { Readable } from 'stream';
import { ioRedis } from '@gitroom/nestjs-libraries/redis/redis.service';
import { ProcessTimeout, runProcess } from './ffmpeg';
import {
  buildMp4Args,
  LocalMediaProcessor,
  probeVideo,
} from './local.media.processor';
import { LocalStorage } from './local.storage';
import { uploadStreamToStorage } from './custom.upload.validation';

const has = (args: string[], text: string) => {
  try {
    return execFileSync('ffmpeg', ['-hide_banner', ...args], {
      stdio: ['ignore', 'pipe', 'ignore'],
    })
      .toString()
      .includes(text);
  } catch {
    return false;
  }
};
const hasFfmpeg = has(['-encoders'], 'libx264');
const hasHevc = has(['-encoders'], 'libx265');
// the production image has it, a Homebrew ffmpeg does not
const hasZscale = has(['-filters'], 'zscale');

const root = mkdtempSync(join(tmpdir(), 'wok903-'));
const uploads = join(root, 'uploads');
const temp = join(root, 'tmp');
mkdirSync(uploads);
mkdirSync(temp);

const RULES = {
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
};

const FULL_HD = { width: 1920, height: 1080, fps: 30 };

const ffmpeg = (...args: string[]) =>
  execFileSync('ffmpeg', ['-v', 'error', '-y', ...args]);

// A phone held upright: landscape frames plus a rotation flag
const phoneMov = (name: string, codec: string, ...encode: string[]) => {
  const file = join(uploads, name);
  ffmpeg(
    ...['-f', 'lavfi', '-i', 'testsrc=size=640x360:rate=30:duration=2'],
    ...['-f', 'lavfi', '-i', 'sine=duration=2'],
    ...['-c:v', codec, ...encode, '-c:a', 'aac'],
    ...['-metadata', 'location=+55.7558+037.6173/', file]
  );
  // ffmpeg versions disagree on the option that sets the flag, so the 90
  // degree matrix goes straight into the header of the first (video) track
  const bytes = readFileSync(file);
  const matrix = bytes.indexOf('tkhd') + 44;
  [0, 0x10000, 0, -0x10000, 0, 0, 0, 0, 0x40000000].forEach((value, index) =>
    bytes.writeInt32BE(value, matrix + index * 4)
  );
  writeFileSync(file, bytes);
  return file;
};

const leftovers = () =>
  readdirSync(temp, { recursive: true }).filter((n) => n !== 'postiz-encode');
// A job reports its result first and removes its directory right after
const nothingLeft = () =>
  vi.waitFor(() => expect(leftovers()).toEqual([]), 5_000);

let jobs = 0;
const submit = (name: string) =>
  new LocalMediaProcessor().submit({
    version: 1,
    type: 'video',
    reference: `job-${jobs++}`,
    source: { url: `https://app.test/uploads/${name}` },
    output: {
      url: `https://app.test/uploads/${name.replace('.mov', '.mp4')}`,
      content_type: 'video/mp4',
    },
    rules: RULES,
  });

const convert = async (name: string) => {
  const processor = new LocalMediaProcessor();
  const id = await submit(name);
  let status = await processor.status(id);
  while (status.status === 'pending') {
    await new Promise((resolve) => setTimeout(resolve, 20));
    status = await processor.status(id);
  }
  return status.status === 'completed' ? status.result : undefined;
};

beforeAll(() => {
  vi.stubEnv('FRONTEND_URL', 'https://app.test');
  vi.stubEnv('STORAGE_PROVIDER', 'local');
  vi.stubEnv('UPLOAD_DIRECTORY', uploads);
  vi.stubEnv('TMPDIR', temp);
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterAll(() => {
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

describe('buildMp4Args', () => {
  it('reads local MOV files only, drops metadata and tone maps HDR only', () => {
    const args = buildMp4Args('/in.mov', '/out.mp4', RULES, {
      ...FULL_HD,
      hdr: false,
    });
    const input = args.indexOf('-i');
    expect(args.slice(input - 4, input)).toEqual([
      '-protocol_whitelist',
      'file',
      '-f',
      'mov',
    ]);
    expect(args.join(' ')).toContain('-map_metadata -1');
    expect(args.join(' ')).toContain('+faststart');
    expect(args.join(' ')).not.toContain('tonemap');
    expect(
      buildMp4Args('/in.mov', '/out.mp4', RULES, {
        ...FULL_HD,
        hdr: true,
      }).join(' ')
    ).toContain('tonemap');
  });
});

describe('buildMp4Args frame rate', () => {
  it('drops to 30 fps before the filters and leaves 30 fps footage alone', () => {
    const filters = (fps: number) => {
      const args = buildMp4Args('/in.mov', '/out.mp4', RULES, {
        ...FULL_HD,
        fps,
        hdr: true,
      });
      expect(args[args.indexOf('-fpsmax') + 1]).toBe('30');
      return args[args.indexOf('-vf') + 1];
    };
    expect(filters(59.94)).toMatch(/^fps=30,scale=/);
    expect(filters(30.02)).toMatch(/^scale=/);
  });
});

describe('runProcess', () => {
  it('kills a process when it is told to stop', async () => {
    const controller = new AbortController();
    const run = runProcess('sleep', ['5'], 5_000, controller.signal);
    controller.abort();
    await expect(run).rejects.toThrow('exited with null');
    await expect(
      runProcess('sleep', ['5'], 5_000, controller.signal)
    ).rejects.toThrow('was stopped');
  });

  it('kills a process that runs over its time', async () => {
    await expect(runProcess('sleep', ['5'], 50)).rejects.toBeInstanceOf(
      ProcessTimeout
    );
  });
});

describe('LocalMediaProcessor', () => {
  it('fails a job it does not know, as after a restart', async () => {
    expect(await new LocalMediaProcessor().status('gone')).toMatchObject({
      status: 'failed',
      error: expect.stringContaining('INTERRUPTED'),
    });
  });

  it('takes MOV only, so ready files stay as uploaded', () => {
    const processor = new LocalMediaProcessor();
    expect(processor.accepts('.mov')).toBe(true);
    expect(processor.accepts('.mp4')).toBe(false);
    expect(processor.accepts('.jpg')).toBe(false);
  });

  it('refuses a file over the size cap', async () => {
    writeFileSync(join(uploads, 'big.mov'), '');
    truncateSync(join(uploads, 'big.mov'), 500 * 1024 * 1024 + 1);
    expect((await convert('big.mov'))?.failure?.code).toBe('TOO_LARGE');
  });
});

describe.skipIf(!hasFfmpeg)('LocalMediaProcessor (real ffmpeg)', () => {
  beforeEach(async () => {
    await nothingLeft();
  });

  const expectUprightMp4 = async (name: string) => {
    const result = await convert(name);
    expect(result).toMatchObject({
      status: 'completed',
      output: { width: 360, height: 640 },
    });
    const output = join(uploads, name.replace('.mov', '.mp4'));
    const info = JSON.parse(
      execFileSync('ffprobe', [
        ...['-v', 'error', '-of', 'json', '-show_streams', '-show_format'],
        output,
      ]).toString()
    );
    expect(info.streams.map((s: any) => s.codec_name)).toEqual(['h264', 'aac']);
    expect(info.streams[0].pix_fmt).toBe('yuv420p');
    expect(JSON.stringify(info)).not.toContain('rotation');
    // the place of the recording does not leave the server
    expect(JSON.stringify(info)).not.toContain('55.7558');
    const bytes = readFileSync(output);
    expect(bytes.indexOf('moov')).toBeLessThan(bytes.indexOf('mdat'));
    await nothingLeft();
  };

  it('turns an upright H.264 MOV into an upright MP4', async () => {
    phoneMov('h264.mov', 'libx264', '-pix_fmt', 'yuv420p');
    await expectUprightMp4('h264.mov');
  }, 60_000);

  it.skipIf(!hasHevc)(
    'turns an upright HEVC MOV into an upright MP4',
    async () => {
      phoneMov(
        'hevc.mov',
        'libx265',
        '-pix_fmt',
        'yuv420p10le',
        '-tag:v',
        'hvc1'
      );
      await expectUprightMp4('hevc.mov');
    },
    60_000
  );

  it.skipIf(!hasHevc || !hasZscale)(
    'converts HDR footage to SDR',
    async () => {
      phoneMov(
        'hdr.mov',
        'libx265',
        ...['-pix_fmt', 'yuv420p10le', '-tag:v', 'hvc1'],
        ...['-color_trc', 'arib-std-b67', '-color_primaries', 'bt2020'],
        ...['-colorspace', 'bt2020nc']
      );
      expect((await probeVideo(join(uploads, 'hdr.mov'))).hdr).toBe(true);
      await expectUprightMp4('hdr.mov');
      expect((await probeVideo(join(uploads, 'hdr.mp4'))).hdr).toBe(false);
    },
    60_000
  );

  it('refuses a video over the duration cap', async () => {
    ffmpeg(
      ...['-f', 'lavfi', '-i', 'color=size=16x16:rate=1:duration=302'],
      ...['-c:v', 'libx264', join(uploads, 'long.mov')]
    );
    expect((await convert('long.mov'))?.failure?.code).toBe('TOO_LONG');
    expect(existsSync(join(uploads, 'long.mp4'))).toBe(false);
  }, 60_000);

  it('refuses damaged files and leaves nothing behind', async () => {
    const bytes = readFileSync(phoneMov('whole.mov', 'libx264'));
    writeFileSync(
      join(uploads, 'cut.mov'),
      bytes.subarray(0, bytes.length / 2)
    );
    writeFileSync(join(uploads, 'noise.mov'), Buffer.alloc(4096, 7));
    expect((await convert('cut.mov'))?.failure?.code).toBe('INVALID');
    expect((await convert('noise.mov'))?.failure?.code).toBe('INVALID');
    expect(existsSync(join(uploads, 'cut.mp4'))).toBe(false);
    await nothingLeft();
  }, 60_000);

  it('queues at most ten jobs and gives up one that waited too long', async () => {
    phoneMov('queued.mov', 'libx264');
    await ioRedis.set('mediaEncodeLock', 'other:1', 'PX', 60_000);
    const ids: string[] = [];
    while (ids.length < 10) {
      ids.push(await submit('queued.mov'));
    }
    await expect(submit('queued.mov')).rejects.toThrow('BUSY');
    await expect(submit('queued.mov')).rejects.toThrow('BUSY');

    const processor = new LocalMediaProcessor();
    expect(await processor.status(ids[0])).toEqual({ status: 'pending' });
    const now = vi
      .spyOn(Date, 'now')
      .mockReturnValue(Date.now() + 21 * 60 * 1000);
    await ioRedis.set('mediaEncodeLock', 'other:1', 'PX', 60_000);
    await processor.status(ids[0]);
    expect(await processor.status(ids[0])).toMatchObject({
      result: { failure: { code: 'BUSY' } },
    });
    now.mockRestore();
    await Promise.all(ids.map((id) => processor.cancel(id)));
    await ioRedis.del('mediaEncodeLock');
  }, 60_000);

  it('does not let an abandoned job hold up the next one', async () => {
    const file = phoneMov('next.mov', 'libx264');
    const abandoned = await submit('next.mov');
    await ioRedis.del(`mediaJobPolled:${abandoned}`);
    expect(existsSync(file)).toBe(true);
    expect((await convert('next.mov'))?.status).toBe('completed');
    await new LocalMediaProcessor().cancel(abandoned);
  }, 60_000);

  it('refuses a video that is too heavy before it is queued', async () => {
    // 8K at 10 fps for four and a half minutes, by repeating six seconds of it
    const part = join(root, 'part.mov');
    ffmpeg(
      ...['-f', 'lavfi', '-i', 'color=size=7680x4320:rate=10:duration=6'],
      ...['-c:v', 'libx264', '-preset', 'ultrafast', part]
    );
    ffmpeg(
      ...['-stream_loop', '44', '-i', part, '-c', 'copy'],
      join(uploads, 'heavy.mov')
    );
    const id = await submit('heavy.mov');
    expect(await ioRedis.zrange('mediaJobs', 0, -1)).not.toContain(id);
    expect(await new LocalMediaProcessor().status(id)).toMatchObject({
      result: { failure: { code: 'TOO_HEAVY' } },
    });
    expect(existsSync(join(uploads, 'heavy.mp4'))).toBe(false);
  }, 60_000);
});

describe.skipIf(!hasFfmpeg)('a MOV with forged headers', () => {
  // The time table (stts) claims one frame; the frames themselves are all there
  it('is weighed by the frames it really has', async () => {
    const part = join(root, 'forged-part.mov');
    const file = join(uploads, 'forged.mov');
    ffmpeg(
      ...['-f', 'lavfi', '-i', 'color=size=7680x4320:rate=10:duration=6'],
      ...['-c:v', 'libx264', '-preset', 'ultrafast', '-bf', '0', part]
    );
    ffmpeg(...['-stream_loop', '44', '-i', part, '-c', 'copy'], file);
    const bytes = readFileSync(file);
    const stts = bytes.lastIndexOf('stts');
    // one entry: 1 frame lasting one tick
    bytes.writeUInt32BE(1, stts + 8);
    bytes.writeUInt32BE(1, stts + 12);
    bytes.writeUInt32BE(1, stts + 16);
    writeFileSync(file, bytes);

    const forged = await probeVideo(file, true);
    expect(forged.fps * forged.durationSeconds).toBeLessThan(100);
    expect(forged.frames).toBeGreaterThan(2_000);
    expect((await convert('forged.mov'))?.failure?.code).toBe('TOO_HEAVY');
  }, 60_000);

  it('cannot hide bigger frames behind a small first one', () => {
    const args = buildMp4Args('/in.mov', '/out.mp4', RULES, {
      ...{ width: 640, height: 360, fps: 30, hdr: false },
    });
    expect(args[args.indexOf('-max_pixels') + 1]).toBe(String(704 * 424));
  });
});

describe('removing files from the local storage', () => {
  const outside = (name: string) => {
    const file = join(root, name);
    mkdirSync(join(file, '..'), { recursive: true });
    writeFileSync(file, 'x');
    return file;
  };

  it('removes an upload by its public URL', async () => {
    const file = join(uploads, 'mine.mp4');
    writeFileSync(file, 'x');
    await expect(
      new LocalStorage(uploads).removeFile('https://app.test/uploads/mine.mp4')
    ).resolves.toBe(true);
    expect(existsSync(file)).toBe(false);
  });

  it.each([
    ['an absolute path', 'abs.mp4', () => join(root, 'abs.mp4')],
    ['dots', 'dots.mp4', () => 'https://app.test/uploads/../dots.mp4'],
    [
      'a similar directory',
      'uploads-old/a.mp4',
      () => `${uploads}-old/a.mp4`,
    ],
    [
      'a similar URL',
      'uploads-old/a.mp4',
      () => 'https://app.test/uploads-old/a.mp4',
    ],
  ])('leaves files outside of the uploads alone (%s)', async (_, name, path) => {
    const file = outside(name);
    vi.spyOn(console, 'warn').mockImplementationOnce(() => undefined);
    await expect(
      new LocalStorage(uploads).removeFile(path())
    ).resolves.toBe(false);
    expect(existsSync(file)).toBe(true);
  });

  it('drops the output of a cancelled job only inside of the uploads', async () => {
    const kept = outside('linked/a.mp4');
    const own = join(uploads, 'own.mp4');
    writeFileSync(own, 'x');
    symlinkSync(join(root, 'linked'), join(uploads, 'linked'));
    vi.spyOn(console, 'warn').mockImplementationOnce(() => undefined);
    for (const name of ['linked/a', 'own']) {
      await ioRedis.set(
        `mediaJob:${name}`,
        JSON.stringify({
          job: {
            source: { url: `https://app.test/uploads/${name}.mov` },
            output: { url: `https://app.test/uploads/${name}.mp4` },
          },
          attempts: 1,
          result: { status: 'completed' },
        })
      );
      await new LocalMediaProcessor().cancel(name);
    }
    expect(existsSync(kept)).toBe(true);
    expect(existsSync(own)).toBe(false);
  });
});

describe('cancelling an upload', () => {
  // loading the service takes seconds on a busy machine, more than a test may
  beforeAll(async () => {
    await import('@gitroom/nestjs-libraries/database/prisma/media/media.service');
  }, 60_000);

  type Row = Record<string, any>;
  // Answers the queries of the repository from memory, by their real "where"
  const matches = (row: Row, where: Row): boolean =>
    Object.entries(where).every(([key, value]) =>
      key === 'OR'
        ? value.some((one: Row) => matches(row, one))
        : typeof value?.contains === 'string'
        ? !!row[key]?.includes(value.contains)
        : (row[key] ?? null) === value
    );
  const setup = async (status: string, posts: Row[] = []) => {
    const { MediaService } = await import(
      '@gitroom/nestjs-libraries/database/prisma/media/media.service'
    );
    const { MediaRepository } = await import(
      '@gitroom/nestjs-libraries/database/prisma/media/media.repository'
    );
    const name = `cancel-${status}.mov`;
    const file = join(uploads, name);
    writeFileSync(file, 'x');
    const row: Row = {
      id: `id-${status}`,
      organizationId: 'owner',
      name,
      path: `https://app.test/uploads/${name}`,
      status,
      deletedAt: null,
    };
    const media = {
      findFirst: vi.fn(async ({ where }: any) =>
        matches(row, where) ? { ...row } : null
      ),
      update: vi.fn(async ({ where, data }: any) => {
        if (!matches(row, where)) {
          throw new Error('Record to update not found');
        }
        return Object.assign(row, data);
      }),
      updateMany: vi.fn(async ({ where, data }: any) => {
        if (!matches(row, where)) {
          return { count: 0 };
        }
        Object.assign(row, data);
        return { count: 1 };
      }),
    };
    const post = {
      findFirst: vi.fn(
        async ({ where }: any) => posts.find((p) => matches(p, where)) || null
      ),
    };
    const repository = new MediaRepository(
      { model: { media } } as any,
      {
        model: { $transaction: (run: any) => run({ media, post }) },
      } as any
    );
    const service = new MediaService(
      repository,
      ...([null, null, null, null] as [any, any, any, any])
    );
    const cancel = vi.spyOn((service as any).processor, 'cancel');
    return { service, media, row, file, cancel };
  };
  const refused = async (
    { service, row, file, cancel }: Awaited<ReturnType<typeof setup>>,
    reason: string
  ) => {
    const { status } = row;
    await expect(service.cancelUpload('owner', row.id)).rejects.toMatchObject({
      status: 409,
      response: { reason },
    });
    expect(row).toMatchObject({ status, deletedAt: null });
    expect(existsSync(file)).toBe(true);
    expect(cancel).not.toHaveBeenCalled();
  };

  it('drops a video that is still processed and is in no post', async () => {
    const { service, row, file, cancel } = await setup('processing', [
      { organizationId: 'owner', deletedAt: null, image: '[{"id":"other"}]' },
      { organizationId: 'owner', deletedAt: new Date(), image: 'id-processing' },
    ]);
    await expect(service.cancelUpload('owner', row.id)).resolves.toEqual({
      id: row.id,
    });
    expect(row).toMatchObject({
      status: 'failed',
      deletedAt: expect.any(Date),
    });
    expect(cancel).toHaveBeenCalledWith(row.id);
    expect(existsSync(file)).toBe(false);
  });

  it.each(['ready', 'failed'])('refuses a media that is %s', async (status) => {
    await refused(await setup(status), 'finished');
  });

  it.each([
    ['the media of a post', { image: '[{"id":"id-processing"}]' }],
    [
      'the media of a thread comment, by its file',
      {
        parentPostId: 'post',
        image: '[{"id":"x","path":"/uploads/cancel-processing.mov"}]',
      },
    ],
    ['the settings of a post', { settings: '{"cover":{"id":"id-processing"}}' }],
    [
      'the text of a post',
      { content: '<img src="https://app.test/uploads/cancel-processing.mov">' },
    ],
  ])('refuses a media used in %s', async (_, post) => {
    await refused(
      await setup('processing', [
        { organizationId: 'owner', deletedAt: null, ...post },
      ]),
      'used'
    );
  });

  it('tells a ready media that is in a post from a free one', async () => {
    // the post knows the file by its new name, after the conversion
    const image = '[{"id":"x","path":"/uploads/cancel-ready.mp4"}]';
    await refused(
      await setup('ready', [
        { organizationId: 'owner', deletedAt: null, image },
      ]),
      'used'
    );
  });

  it('names the media, not its file, when the file was not removed', async () => {
    const { service, row, file } = await setup('processing');
    row.path = join(root, 'elsewhere.mov');
    vi.spyOn(console, 'warn').mockImplementationOnce(() => undefined);
    const error = vi.mocked(console.error);
    error.mockClear();
    await service.cancelUpload('owner', row.id);
    expect(existsSync(file)).toBe(true);
    expect(error).toHaveBeenCalledOnce();
    expect(String(error.mock.calls[0])).toContain(row.id);
    expect(String(error.mock.calls[0])).not.toMatch(/\.mov|elsewhere/);
  });

  it('refuses when the processing ends right after the status was read', async () => {
    const found = await setup('processing');
    found.media.findFirst.mockImplementationOnce(async () => {
      const before = { ...found.row };
      found.row.status = 'ready';
      return before;
    });
    await expect(
      found.service.cancelUpload('owner', found.row.id)
    ).rejects.toMatchObject({ status: 409, response: { reason: 'finished' } });
    expect(found.row).toMatchObject({ status: 'ready', deletedAt: null });
    expect(existsSync(found.file)).toBe(true);
  });

  it('refuses when a post is created right after the media was held', async () => {
    const posts: Row[] = [];
    const found = await setup('processing', posts);
    const held = found.media.updateMany.getMockImplementation()!;
    found.media.updateMany.mockImplementationOnce(async (query) => {
      const result = await held(query);
      posts.push({
        organizationId: 'owner',
        deletedAt: null,
        image: `[{"id":"${found.row.id}"}]`,
      });
      return result;
    });
    await refused(found, 'used');
  });

  it.each(['processing', 'ready'])(
    'gives another organization neither the status nor the cancel (%s)',
    async (status) => {
      const { service, media, row, file, cancel } = await setup(status);
      for (const call of [
        service.getMediaStatus('stranger', row.id),
        service.cancelUpload('stranger', row.id),
      ]) {
        await expect(call).rejects.toMatchObject({ status: 404 });
      }
      // a plain delete is refused by the "where" of the repository
      await expect(service.deleteMedia('stranger', row.id)).rejects.toThrow();
      expect(media.updateMany).not.toHaveBeenCalled();
      expect(row).toMatchObject({ status, deletedAt: null });
      expect(cancel).not.toHaveBeenCalled();
      expect(existsSync(file)).toBe(true);
    }
  );

  it('looks media up within the organization only', async () => {
    const { MediaRepository } = await import(
      '@gitroom/nestjs-libraries/database/prisma/media/media.repository'
    );
    const media = {
      findFirst: vi.fn(),
      update: vi.fn(),
    };
    const repository = new MediaRepository(
      { model: { media } } as any,
      null as any
    );
    repository.getMediaStatus('org', 'm');
    repository.deleteMedia('org', 'm');
    repository.finishProcessing('org', 'm', {});
    for (const [{ where }] of [
      ...media.findFirst.mock.calls,
      ...media.update.mock.calls,
    ]) {
      expect(where).toMatchObject({ id: 'm', organizationId: 'org' });
    }
  });
});

describe.skipIf(!hasFfmpeg)('uploading a MOV', () => {
  const stream = (file: string) =>
    Readable.toWeb(Readable.from([readFileSync(file)])) as any;

  it('is accepted only by a caller that has it converted', async () => {
    const file = phoneMov('up.mov', 'libx264');
    const storage = new LocalStorage(uploads);
    await expect(uploadStreamToStorage(storage, stream(file))).rejects.toThrow(
      'Unsupported file type.'
    );
    expect(
      await uploadStreamToStorage(storage, stream(file), 0, true)
    ).toMatchObject({ mimetype: 'video/quicktime', ext: 'mov' });
    await expect(
      uploadStreamToStorage(storage, stream(file), 501 * 1024 * 1024, true)
    ).rejects.toThrow('File is too large.');
  });

  it('ends as an MP4 record and keeps no MOV on the disk', async () => {
    const { MediaService } = await import(
      '@gitroom/nestjs-libraries/database/prisma/media/media.service'
    );
    const rows: Record<string, any> = {};
    const repository = {
      saveFile: (organizationId: string, name: string, path: string) =>
        (rows[name] = {
          id: name,
          organizationId,
          name,
          path,
          status: 'ready',
        }),
      startProcessing: (_org: string, id: string) =>
        (rows[id].status = 'processing'),
      finishProcessing: (_org: string, id: string, { error, ...data }: any) =>
        Object.assign(rows[id], data, {
          status: error ? 'failed' : 'ready',
          processingError: error || null,
        }),
      getMediaById: (id: string) => ({ ...rows[id] }),
      getMediaStatus: (_org: string, id: string) => rows[id],
    };
    const start = vi.fn();
    const service = new MediaService(
      repository as any,
      null as any,
      null as any,
      null as any,
      { client: { getRawClient: () => ({ workflow: { start } }) } } as any
    );
    const upload = async (file: string) => {
      const stored = await uploadStreamToStorage(
        new LocalStorage(uploads),
        stream(file),
        0,
        true
      );
      const media = await service.saveDirectUpload('org', stored as any);
      expect(media.status).toBe('processing');
      const jobId = await service.submitProcessing(media.id);
      while (!(await service.checkProcessing(media.id, jobId!))) {
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      return rows[media.id];
    };
    const onDisk = (row: any) =>
      join(uploads, row.path.slice('https://app.test/uploads'.length));

    const good = await upload(phoneMov('svc.mov', 'libx264'));
    expect(start).toHaveBeenCalledWith(
      'processMediaWorkflow',
      expect.anything()
    );
    expect(good).toMatchObject({
      status: 'ready',
      name: expect.stringMatching(/\.mp4$/),
      path: expect.stringMatching(/\.mp4$/),
    });
    expect(existsSync(onDisk(good))).toBe(true);
    expect(existsSync(onDisk(good).replace('.mp4', '.mov'))).toBe(false);

    const whole = readFileSync(join(uploads, 'svc.mov'));
    writeFileSync(join(root, 'half.mov'), whole.subarray(0, whole.length / 2));
    const bad = await upload(join(root, 'half.mov'));
    expect(bad).toMatchObject({
      status: 'failed',
      processingError: 'INVALID: The video file is damaged',
    });
    expect(existsSync(onDisk(bad))).toBe(false);
  }, 60_000);

  it('leaves other files out of the processor', async () => {
    const { UploadFactory } = await import('./upload.factory');
    expect(UploadFactory.createProcessor()?.accepts?.('.mp4')).toBe(false);
    expect(UploadFactory.processorEnabled()).toBe(false);
  });
});
