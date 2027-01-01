import { copyFile, stat } from 'fs/promises';
import { join } from 'path';
import { ioRedis } from '@gitroom/nestjs-libraries/redis/redis.service';
import {
  QUICKTIME_MAX_BYTES,
  QUICKTIME_MAX_PIXELS,
  QUICKTIME_MAX_SECONDS,
} from '@gitroom/helpers/utils/quicktime.constants';
import { resolveAppOwnedLocalUploadFilePath } from '@gitroom/helpers/utils/local.upload.path';
import { removeLocalUploadFile } from '@gitroom/helpers/utils/media.source';
import {
  IMediaProcessor,
  MediaProcessorJob,
  MediaProcessorResult,
  MediaProcessorStatus,
} from './media.processor.interface';
import {
  acquireEncodeLock,
  isEncoding,
  ProcessTimeout,
  releaseEncodeLock,
  removeAbandonedEncodes,
  renewEncodeLock,
  runProcess,
  SAFE_INPUT,
  withEncodeLock,
} from './ffmpeg';

const ENCODE_TIMEOUT_MS = 20 * 60 * 1000;
const PROBE_TIMEOUT_MS = 30 * 1000;
// Waiting plus encoding stays under the hour processMediaWorkflow polls for
const MAX_WAIT_MS = 20 * 60 * 1000;
const MAX_QUEUED = 10;
// The first run and one more after a restart; a video that takes the server down
// with it is not tried forever
const MAX_ATTEMPTS = 2;
const KEEP_JOB_MS = 2 * 60 * 60 * 1000;
// The workflow polls every few seconds. A job nobody asked about for this long
// has lost its workflow and must not hold up the ones behind it
const ABANDONED_MS = 3 * 60 * 1000;
// 60 fps doubles the work of the filters and the encoder, and no platform needs it
const MAX_OUTPUT_FPS = 30;
// Decoder, filters and encoder run side by side. One thread for each of the
// first two and two for x264 keep the job at 2-2.5 cores out of the 4 of the
// production box; above 1080p the lone decoder starves the rest, and a second
// thread there still makes two cores
const ENCODER_THREADS = '2';
// 8K: a frame bigger than this only exists to eat memory
const MAX_PIXELS = 7680 * 4320;
const HDR_TRANSFERS = ['arib-std-b67', 'smpte2084'];

class ProcessingFailure extends Error {
  constructor(public code: string, message: string) {
    super(message);
  }
}

type Probe = {
  width: number;
  height: number;
  durationSeconds: number;
  fps: number;
  // really in the file, whatever its headers say; 0 when not counted
  frames: number;
  hdr: boolean;
};

export const probeVideo = async (
  path: string,
  countFrames = false
): Promise<Probe> => {
  const { streams, format } = JSON.parse(
    await runProcess(
      'ffprobe',
      [
        '-v',
        'error',
        ...SAFE_INPUT,
        '-select_streams',
        'v:0',
        // reads the file through without decoding it
        ...(countFrames ? ['-count_packets'] : []),
        '-show_entries',
        'stream=width,height,color_transfer,avg_frame_rate,nb_read_packets:format=duration',
        '-of',
        'json',
        path,
      ],
      PROBE_TIMEOUT_MS
    )
  );
  const video = streams?.[0];
  const durationSeconds = Number(format?.duration);
  if (!video?.width || !video?.height || !(durationSeconds > 0)) {
    throw new Error('No video stream');
  }
  const [count, seconds] = String(video.avg_frame_rate).split('/').map(Number);
  return {
    width: video.width,
    height: video.height,
    durationSeconds,
    fps: count / seconds || MAX_OUTPUT_FPS,
    frames: Number(video.nb_read_packets) || 0,
    hdr: HDR_TRANSFERS.includes(video.color_transfer),
  };
};

// ffmpeg applies the rotation flag of a phone recording before the filters, so
// the output is upright by itself. Metadata is dropped because an iPhone
// writes the place of the recording there.
export const buildMp4Args = (
  input: string,
  output: string,
  { short_side_max, long_side_max, video }: MediaProcessorJob['rules'],
  { width, height, fps, hdr }: Pick<Probe, 'width' | 'height' | 'fps' | 'hdr'>
) => {
  const maxFps = Math.min(video?.fps_max || MAX_OUTPUT_FPS, MAX_OUTPUT_FPS);
  const ratio = `min(1,min(${short_side_max}/min(iw,ih),${long_side_max}/max(iw,ih)))`;
  return [
    '-v',
    'error',
    '-y',
    '-threads',
    width * height > 1920 * 1080 ? '2' : '1',
    '-max_pixels',
    // the frames may not grow past the size the clip was let in with; decoders
    // round the size up to whole blocks
    String(Math.min(MAX_PIXELS, (width + 64) * (height + 64))),
    ...SAFE_INPUT,
    '-i',
    input,
    '-map',
    '0:v:0',
    '-map',
    '0:a:0?',
    '-map_metadata',
    '-1',
    '-map_chapters',
    '-1',
    '-filter_threads',
    '1',
    '-vf',
    [
      // before the filters, so the dropped frames cost nothing but decoding
      ...(fps > maxFps + 1 ? [`fps=${maxFps}`] : []),
      `scale=w='trunc(iw*${ratio}/2)*2':h='trunc(ih*${ratio}/2)*2'`,
      // iPhones film in HDR by default; without this an 8-bit copy is washed out
      ...(hdr
        ? [
            'zscale=t=linear:npl=100',
            'format=gbrpf32le',
            'zscale=p=bt709',
            'tonemap=tonemap=hable:desat=0',
            'zscale=t=bt709:m=bt709:r=tv',
          ]
        : []),
      `format=${video?.pixel_format}`,
    ].join(','),
    '-fpsmax',
    String(maxFps),
    '-c:v',
    'libx264',
    '-preset',
    'veryfast',
    '-profile:v',
    String(video?.profile),
    '-crf',
    String(video?.quality),
    // bounds the file size whatever the footage is
    '-maxrate',
    '8M',
    '-bufsize',
    '16M',
    '-threads',
    ENCODER_THREADS,
    '-c:a',
    'aac',
    '-b:a',
    `${video?.audio_bitrate_kbps}k`,
    '-ar',
    String(video?.audio_sample_rate),
    '-ac',
    '2',
    '-movflags',
    '+faststart',
    output,
  ];
};

type LocalJob = {
  job: MediaProcessorJob;
  createdAt: number;
  attempts: number;
  input?: Probe;
  result?: MediaProcessorResult;
};

const QUEUE = 'mediaJobs';
const jobKey = (id: string) => `mediaJob:${id}`;
const polledKey = (id: string) => `mediaJobPolled:${id}`;

// Converts QuickTime uploads with the ffmpeg of the image, for installs that
// keep media on local disk. The jobs and their order live in Redis, so any
// orchestrator process can answer for a job. Nothing runs a queue: the poll of
// a job whose turn has come starts it, which also restarts a job whose process
// has died.
export class LocalMediaProcessor implements IMediaProcessor {
  accepts(extension: string) {
    return extension === '.mov';
  }

  async submit(job: MediaProcessorJob): Promise<string> {
    const id = job.reference;
    const entry: LocalJob = { job, createdAt: 0, attempts: 0 };
    try {
      entry.input = await this.inspect(job);
    } catch (err) {
      entry.result = this.failed(job, err);
    }
    entry.createdAt = Date.now();
    await ioRedis.set(jobKey(id), JSON.stringify(entry), 'PX', KEEP_JOB_MS);
    if (entry.result) {
      return id;
    }

    await this.markPolled(id);
    await ioRedis.zadd(QUEUE, entry.createdAt, id);
    // joined first and counted after, so parallel uploads cannot all slip in
    if ((await this.waiting()).indexOf(id) >= MAX_QUEUED) {
      await this.cancel(id);
      throw new Error('BUSY: Too many videos are being converted');
    }
    return id;
  }

  async status(id: string): Promise<MediaProcessorStatus> {
    // a job writes its result before it lets the lock go, so looking at the
    // lock first never takes a finished job for a stopped one
    const encoding = await isEncoding(id);
    const entry = await this.read(id);
    if (!entry) {
      return {
        status: 'failed',
        error: 'INTERRUPTED: The conversion was interrupted',
      };
    }
    if (entry.result) {
      return { status: 'completed', result: entry.result };
    }

    await this.markPolled(id);
    if (!encoding) {
      await this.startInTurn(id, entry);
    }
    return { status: 'pending' };
  }

  async cancel(id: string) {
    // whoever encodes it notices that the entry is gone and stops
    const entry: LocalJob | null = JSON.parse(
      (await ioRedis.getdel(jobKey(id))) || 'null'
    );
    await ioRedis.zrem(QUEUE, id);
    if (entry?.result?.status === 'completed') {
      await this.removeOutput(entry.job);
    }
    if (entry?.attempts && !entry.result) {
      // not awaited: a dead process keeps its lock for up to half a minute
      this.stopAbandoned(id).catch((err) =>
        console.error(`Could not stop converting media ${id}:`, err)
      );
    }
  }

  // A live process stops its ffmpeg by itself, a dead one cannot
  private async stopAbandoned(id: string) {
    while (await isEncoding(id)) {
      await new Promise((resolve) => setTimeout(resolve, 1_000));
    }
    // whoever has the lock by now has cleaned up on taking it
    const token = await acquireEncodeLock('cleanup');
    if (token) {
      try {
        await removeAbandonedEncodes(token);
      } finally {
        await releaseEncodeLock(token);
      }
    }
  }

  private async read(id: string): Promise<LocalJob | null> {
    return JSON.parse((await ioRedis.get(jobKey(id))) || 'null');
  }

  // False when the job was cancelled in the meantime
  private async write(id: string, entry: LocalJob) {
    return !!(await ioRedis.set(
      jobKey(id),
      JSON.stringify(entry),
      'PX',
      KEEP_JOB_MS,
      'XX'
    ));
  }

  private async finish(
    id: string,
    entry: LocalJob,
    result: MediaProcessorResult
  ) {
    const written = await this.write(id, { ...entry, result });
    await ioRedis.zrem(QUEUE, id);
    return written;
  }

  private async markPolled(id: string) {
    await ioRedis.set(polledKey(id), '1', 'PX', ABANDONED_MS);
  }

  // The jobs somebody still waits for, the oldest first
  private async waiting() {
    const ids: string[] = [];
    for (const id of await ioRedis.zrange(QUEUE, 0, -1)) {
      if (await ioRedis.get(polledKey(id))) {
        ids.push(id);
      } else if (!(await ioRedis.get(jobKey(id)))) {
        await ioRedis.zrem(QUEUE, id);
      }
    }
    return ids;
  }

  private async startInTurn(id: string, { createdAt }: LocalJob) {
    const late = Date.now() - createdAt > MAX_WAIT_MS;
    if (!late && (await this.waiting())[0] !== id) {
      return;
    }

    const token = await acquireEncodeLock(id);
    if (!token) {
      // nobody runs this one, so it can be given up without the lock
      const entry = late ? await this.read(id) : null;
      if (entry && !entry.result && !(await isEncoding(id))) {
        await this.finish(id, entry, this.expired(entry));
      }
      return;
    }

    try {
      // read again: under the lock nobody else changes it
      const entry = await this.read(id);
      if (!entry || entry.result) {
        return await releaseEncodeLock(token);
      }
      if (late || entry.attempts >= MAX_ATTEMPTS) {
        // no run follows that would stop the ffmpeg of the dead process
        if (entry.attempts) {
          await removeAbandonedEncodes(token);
        }
        await this.finish(id, entry, this.expired(entry));
        return await releaseEncodeLock(token);
      }
      const started = { ...entry, attempts: entry.attempts + 1 };
      if (!(await this.write(id, started))) {
        return await releaseEncodeLock(token);
      }
      // not awaited: the polls that follow report on it
      this.run(id, started, token).catch((err) =>
        console.error(`Could not finish converting media ${id}:`, err)
      );
    } catch (err) {
      await releaseEncodeLock(token).catch(() => undefined);
      throw err;
    }
  }

  private run(id: string, entry: LocalJob, token: string) {
    return withEncodeLock(
      token,
      async (signal, dir) => {
        let result: MediaProcessorResult;
        try {
          result = {
            version: 1,
            reference: id,
            status: 'completed',
            actions: ['transcode'],
            output: await this.convert(entry, token, signal, dir),
          };
        } catch (err) {
          if (signal.aborted) {
            return;
          }
          result = this.failed(entry.job, err);
        }
        // another process has taken the job over: its result is the one
        if (!(await renewEncodeLock(token))) {
          return;
        }
        if (!(await this.finish(id, entry, result))) {
          await this.removeOutput(entry.job);
        }
      },
      async () => {
        const current = await this.read(id);
        return !!current && !current.result;
      }
    );
  }

  private expired({ job, attempts }: LocalJob) {
    return this.failed(
      job,
      attempts
        ? new ProcessingFailure('INTERRUPTED', 'The server was restarted')
        : new ProcessingFailure('BUSY', 'Waited in the queue for too long')
    );
  }

  private failed(job: MediaProcessorJob, err: unknown): MediaProcessorResult {
    const failure =
      err instanceof ProcessingFailure
        ? err
        : err instanceof ProcessTimeout
        ? new ProcessingFailure('TOO_HEAVY', 'The conversion took too long')
        : new ProcessingFailure('FAILED', 'The video could not be converted');
    // the details name paths on the server, so they stay in the log
    console.error(`Could not convert media ${job.reference}:`, err);
    return {
      version: 1,
      reference: job.reference,
      status: 'failed',
      actions: [],
      failure: {
        code: failure.code,
        message: failure.message,
        retryable: false,
      },
    };
  }

  private paths(job: MediaProcessorJob) {
    const source = resolveAppOwnedLocalUploadFilePath(job.source.url);
    const target = resolveAppOwnedLocalUploadFilePath(job.output.url);
    if (!source || !target) {
      throw new Error(`Not a local upload: ${job.source.url}`);
    }
    return { source, target };
  }

  private async removeOutput(job: MediaProcessorJob) {
    await removeLocalUploadFile(job.output.url).catch(() => undefined);
  }

  // Refuses what cannot be converted before it takes a place in the queue
  private async inspect(job: MediaProcessorJob) {
    const { source } = this.paths(job);
    if ((await stat(source)).size > QUICKTIME_MAX_BYTES) {
      throw new ProcessingFailure('TOO_LARGE', 'The video is too large');
    }

    const input = await probeVideo(source, true).catch((err) => {
      console.error(`Could not read media ${job.reference}:`, err);
      throw new ProcessingFailure('INVALID', 'The video file is damaged');
    });
    if (input.durationSeconds > QUICKTIME_MAX_SECONDS) {
      throw new ProcessingFailure('TOO_LONG', 'The video is too long');
    }
    // the time table of a MOV can be forged to look short, the frames cannot
    const { width, height, fps, durationSeconds } = input;
    const frames = Math.max(input.frames, fps * durationSeconds);
    if (width * height * frames > QUICKTIME_MAX_PIXELS) {
      throw new ProcessingFailure('TOO_HEAVY', 'The video is too heavy');
    }
    return input;
  }

  private async convert(
    { job, input }: LocalJob,
    token: string,
    signal: AbortSignal,
    dir: string
  ) {
    const { source, target } = this.paths(job);
    const output = join(dir, 'output.mp4');
    await runProcess(
      'nice',
      ['-n', '19', 'ffmpeg', ...buildMp4Args(source, output, job.rules, input!)],
      ENCODE_TIMEOUT_MS,
      signal
    );
    const { width, height, durationSeconds } = await probeVideo(output);
    // ffmpeg skips what it cannot decode, which would publish half a video
    if (durationSeconds < input!.durationSeconds * 0.9 - 1) {
      throw new ProcessingFailure('INVALID', 'The video file is damaged');
    }
    signal.throwIfAborted();
    if (!(await renewEncodeLock(token))) {
      throw new Error('The encode lock is lost');
    }
    try {
      await copyFile(output, target);
    } catch (err) {
      await this.removeOutput(job);
      throw err;
    }
    return {
      width,
      height,
      duration_seconds: durationSeconds,
      bytes: (await stat(target)).size,
      content_type: job.output.content_type,
    };
  }
}
