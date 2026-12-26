import { copyFile, stat, unlink } from 'fs/promises';
import { join } from 'path';
import { makeId } from '@gitroom/nestjs-libraries/services/make.is';
import {
  QUICKTIME_MAX_BYTES,
  QUICKTIME_MAX_SECONDS,
} from '@gitroom/helpers/utils/quicktime.constants';
import { resolveAppOwnedLocalUploadFilePath } from '@gitroom/helpers/utils/local.upload.path';
import {
  IMediaProcessor,
  MediaProcessorJob,
  MediaProcessorResult,
  MediaProcessorStatus,
} from './media.processor.interface';
import {
  ProcessTimeout,
  runProcess,
  runSerially,
  SAFE_INPUT,
  withTempDir,
} from './ffmpeg';

const ENCODE_TIMEOUT_MS = 20 * 60 * 1000;
const PROBE_TIMEOUT_MS = 30 * 1000;
// Waiting plus encoding stays under the hour processMediaWorkflow polls for
const MAX_WAIT_MS = 20 * 60 * 1000;
const MAX_QUEUED = 10;
const KEEP_FINISHED_MS = 2 * 60 * 60 * 1000;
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
  hdr: boolean;
};

export const probeVideo = async (path: string): Promise<Probe> => {
  const { streams, format } = JSON.parse(
    await runProcess(
      'ffprobe',
      [
        '-v',
        'error',
        ...SAFE_INPUT,
        '-select_streams',
        'v:0',
        '-show_entries',
        'stream=width,height,color_transfer:format=duration',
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
  return {
    width: video.width,
    height: video.height,
    durationSeconds,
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
  { width, height, hdr }: Pick<Probe, 'width' | 'height' | 'hdr'>
) => {
  const ratio = `min(1,min(${short_side_max}/min(iw,ih),${long_side_max}/max(iw,ih)))`;
  return [
    '-v',
    'error',
    '-y',
    '-threads',
    width * height > 1920 * 1080 ? '2' : '1',
    '-max_pixels',
    String(MAX_PIXELS),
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
    String(video?.fps_max),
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
  createdAt: number;
  finishedAt?: number;
  result?: MediaProcessorResult;
};

// Shared by every instance in the process, like the encode queue itself
const jobs = new Map<string, LocalJob>();
let queue: Promise<unknown> = Promise.resolve();

// Converts QuickTime uploads with the ffmpeg of the image, for installs that
// keep media on local disk. Jobs live in the memory of the orchestrator: after
// a restart the workflow asks for an unknown id and the media is failed.
export class LocalMediaProcessor implements IMediaProcessor {
  accepts(extension: string) {
    return extension === '.mov';
  }

  async submit(job: MediaProcessorJob): Promise<string> {
    let queued = 0;
    for (const [id, { finishedAt }] of jobs) {
      if (!finishedAt) {
        queued++;
      } else if (Date.now() - finishedAt > KEEP_FINISHED_MS) {
        jobs.delete(id);
      }
    }
    if (queued >= MAX_QUEUED) {
      throw new Error('BUSY: Too many videos are being converted');
    }

    const id = makeId(20);
    const entry: LocalJob = { createdAt: Date.now() };
    jobs.set(id, entry);
    // Joins the shared encode queue one job at a time, so a story encode that
    // a publication is waiting for never stands behind more than one upload
    queue = queue.then(() =>
      runSerially(async () => {
        entry.result = await this.run(job, entry);
        entry.finishedAt = Date.now();
      })
    );
    return id;
  }

  async status(id: string): Promise<MediaProcessorStatus> {
    const job = jobs.get(id);
    if (!job) {
      return {
        status: 'failed',
        error: 'INTERRUPTED: The conversion was interrupted',
      };
    }
    return job.result
      ? { status: 'completed', result: job.result }
      : { status: 'pending' };
  }

  // Never throws: whatever goes wrong becomes a failed result
  private async run(
    job: MediaProcessorJob,
    { createdAt }: LocalJob
  ): Promise<MediaProcessorResult> {
    try {
      if (Date.now() - createdAt > MAX_WAIT_MS) {
        throw new ProcessingFailure('BUSY', 'Waited in the queue for too long');
      }
      return {
        version: 1,
        reference: job.reference,
        status: 'completed',
        actions: ['transcode'],
        output: await this.convert(job),
      };
    } catch (err) {
      const failure =
        err instanceof ProcessingFailure
          ? err
          : err instanceof ProcessTimeout
          ? new ProcessingFailure('TIMEOUT', 'The conversion took too long')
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
  }

  private async convert(job: MediaProcessorJob) {
    const source = resolveAppOwnedLocalUploadFilePath(job.source.url);
    const target = resolveAppOwnedLocalUploadFilePath(job.output.url);
    if (!source || !target) {
      throw new Error(`Not a local upload: ${job.source.url}`);
    }

    if ((await stat(source)).size > QUICKTIME_MAX_BYTES) {
      throw new ProcessingFailure('TOO_LARGE', 'The video is too large');
    }

    const input = await probeVideo(source).catch((err) => {
      console.error(`Could not read media ${job.reference}:`, err);
      throw new ProcessingFailure('INVALID', 'The video file is damaged');
    });
    if (input.durationSeconds > QUICKTIME_MAX_SECONDS) {
      throw new ProcessingFailure('TOO_LONG', 'The video is too long');
    }

    return withTempDir(async (dir) => {
      const output = join(dir, 'output.mp4');
      await runProcess(
        'nice',
        [
          '-n',
          '19',
          'ffmpeg',
          ...buildMp4Args(source, output, job.rules, input),
        ],
        ENCODE_TIMEOUT_MS
      );
      const { width, height, durationSeconds } = await probeVideo(output);
      // ffmpeg skips what it cannot decode, which would publish half a video
      if (durationSeconds < input.durationSeconds * 0.9 - 1) {
        throw new ProcessingFailure('INVALID', 'The video file is damaged');
      }
      try {
        await copyFile(output, target);
      } catch (err) {
        await unlink(target).catch(() => {});
        throw err;
      }
      return {
        width,
        height,
        duration_seconds: durationSeconds,
        bytes: (await stat(target)).size,
        content_type: job.output.content_type,
      };
    });
  }
}
