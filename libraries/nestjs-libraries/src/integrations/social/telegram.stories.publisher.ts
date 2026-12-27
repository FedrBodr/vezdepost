import { createHash } from 'crypto';
import type { KeyValueStore } from '@gitroom/nestjs-libraries/integrations/social/telegram.kv.store';
import { TelegramApiError } from '@gitroom/nestjs-libraries/integrations/social/telegram.rich.api';

// Long enough for Temporal retries of one publication run.
const RUN_PROGRESS_TTL_MS = 30 * 24 * 60 * 60 * 1_000;
// After a full success progress only has to survive the workflow re-running
// postSocial (minutes); a repeat post (>= 1 day later) must publish again.
export const COMPLETED_PROGRESS_TTL_MS = 60 * 60 * 1_000;
// Transport failures after the upload started: Telegram may have published it.
const AMBIGUOUS_ERROR = /timed out|ECONNRESET|socket hang up/i;

export type StoryFrame = { index: number; path: string };
export type FrameResult = {
  index: number;
  state: 'published' | 'skipped' | 'failed' | 'unknown' | 'pending';
  storyId?: number;
  error?: string;
  cause?: unknown;
};

type Progress = { state: 'in_flight' } | { state: 'done'; storyId: number };

export const formatStorySeriesError = (results: FrameResult[]) => {
  const done = results.filter(
    (r) => r.state === 'published' || r.state === 'skipped'
  );
  const lines = results
    .filter((r) => r.state === 'failed' || r.state === 'unknown')
    .map((r) =>
      r.state === 'unknown'
        ? `Story ${
            r.index + 1
          }: result unknown, check your Telegram stories before retrying`
        : `Story ${r.index + 1}: ${r.error}`
    );
  const pending = results.filter((r) => r.state === 'pending').length;
  return [
    `Published ${done.length}/${results.length} stories.`,
    ...lines,
    ...(pending ? [`${pending} stories were not attempted.`] : []),
  ].join('\n');
};

export class StorySeriesError extends Error {
  constructor(public readonly results: FrameResult[]) {
    super(formatStorySeriesError(results));
    this.name = 'StorySeriesError';
  }
}

/**
 * Progress is keyed by file (plus its occurrence), not by position, so
 * reordering media never re-sends a published story and a replaced file
 * never counts as published.
 */
const progressKeys = (postId: string, frames: StoryFrame[]) => {
  const seen = new Map<string, number>();
  return frames.map((frame) => {
    const hash = createHash('sha1').update(frame.path).digest('hex');
    const occurrence = seen.get(hash) ?? 0;
    seen.set(hash, occurrence + 1);
    return `telegram-stories:progress:${postId}:${hash}:${occurrence}`;
  });
};

const REJECTIONS: Array<[RegExp, string]> = [
  [
    /STORIES_TOO_MUCH/i,
    'too many active stories, wait until some expire or delete them',
  ],
  [
    /STORY_SEND_FLOOD|too many requests/i,
    'the limit of stories is reached, try again later',
  ],
  [/PREMIUM/i, 'Telegram Premium is required for this story'],
  [
    /not enough rights|BUSINESS_CONNECTION|RIGHT_FORBIDDEN/i,
    'the bot is not allowed to publish stories, enable "Manage stories" for it in Telegram Business',
  ],
];

const CONNECTION_CODES =
  /^(ECONNRESET|ECONNREFUSED|ECONNABORTED|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|EPIPE|ENETUNREACH|EHOSTUNREACH|UND_ERR_\w+)$/;
const CONNECTION_MESSAGES =
  /^(fetch failed|socket hang up|Telegram \w+ timed out|Remote media .*(timed out|timeout)|Remote media request failed with (429|5\d\d))$/;

/** The code of a network failure, an empty string when it has none. */
const connectionFailure = (error: unknown): string | undefined => {
  if (!(error instanceof Error)) {
    return undefined;
  }
  // fetch hides the network error in the cause
  const code = [error, (error as { cause?: unknown }).cause]
    .map((item) => (item as NodeJS.ErrnoException)?.code)
    .find((value) => CONNECTION_CODES.test(String(value)));
  return code ?? (CONNECTION_MESSAGES.test(error.message) ? '' : undefined);
};

const KNOWN_FAILURES: Array<[RegExp, string]> = [
  [/^ff(mpeg|probe) |video duration/, 'Could not process the video file'],
  [
    /^Input (buffer|file) /,
    'The photo is damaged or its format is not supported',
  ],
  [/^(Remote media|Media source) is too large$/, 'The media file is too large'],
  [/remote media|media source/i, 'Could not download the media file'],
];

/**
 * What the user reads when a story did not go out. Any other error may carry
 * paths and addresses of the server, so its text stays in the log.
 */
export const storyErrorMessage = (error: unknown): string => {
  if (error instanceof StorySeriesError) {
    return error.message;
  }
  if (error instanceof TelegramApiError) {
    const reason = error.message.replace(/^(Bad Request|Forbidden): /, '');
    const known = REJECTIONS.find(([pattern]) => pattern.test(reason))?.[1];
    return `Telegram rejected the story: ${
      known ? `${known} (${reason})` : reason
    }`;
  }
  const code = connectionFailure(error);
  if (code !== undefined) {
    return `Connection failed${code ? ` (${code})` : ''}, try again later`;
  }
  const message = error instanceof Error ? error.message : '';
  // Limits checked by telegram.stories.media
  if (/^Story (photo|video) /.test(message)) {
    return message;
  }
  return (
    KNOWN_FAILURES.find(([pattern]) => pattern.test(message))?.[1] ||
    'Could not publish the story because of an internal error'
  );
};

/** Only failures that may pass by themselves: network, 429 and 5xx. */
export const isRetryableStoryError = (error: unknown): boolean => {
  if (error instanceof StorySeriesError) {
    const failed = error.results.find((result) => result.state === 'failed');
    return !!failed && isRetryableStoryError(failed.cause);
  }
  if (error instanceof TelegramApiError) {
    return error.errorCode === 429 || (error.errorCode ?? 0) >= 500;
  }
  return connectionFailure(error) !== undefined;
};

const isAmbiguous = (error: unknown) =>
  !(error instanceof TelegramApiError) &&
  error instanceof Error &&
  AMBIGUOUS_ERROR.test(error.message);

/**
 * Publishes frames in media order. Each frame is prepared before it is
 * claimed, so download or transcoding failures stay retryable. The series
 * stops at the first frame that did not go out to keep story order; a frame
 * whose upload outcome is unknown is never re-sent.
 */
export const publishStorySeries = async <P>({
  postId,
  frames,
  store,
  prepare,
  send,
}: {
  postId: string;
  frames: StoryFrame[];
  store: KeyValueStore;
  prepare: (frame: StoryFrame) => Promise<P>;
  send: (frame: StoryFrame, prepared: P) => Promise<number>;
}) => {
  const keys = progressKeys(postId, frames);
  const results: FrameResult[] = [];
  let stopped = false;

  for (const [position, frame] of frames.entries()) {
    if (stopped) {
      results.push({ index: frame.index, state: 'pending' });
      continue;
    }
    const key = keys[position];
    const raw = await store.get(key);
    const progress: Progress | null = raw ? JSON.parse(raw) : null;
    if (progress?.state === 'done') {
      results.push({
        index: frame.index,
        state: 'skipped',
        storyId: progress.storyId,
      });
      continue;
    }
    if (progress?.state === 'in_flight') {
      results.push({ index: frame.index, state: 'unknown' });
      stopped = true;
      continue;
    }

    let prepared: P;
    try {
      prepared = await prepare(frame);
    } catch (error) {
      results.push({
        index: frame.index,
        state: 'failed',
        error: storyErrorMessage(error),
        cause: error,
      });
      stopped = true;
      continue;
    }

    const claimed = await store.set(
      key,
      JSON.stringify({ state: 'in_flight' }),
      'PX',
      RUN_PROGRESS_TTL_MS,
      'NX'
    );
    if (claimed !== 'OK') {
      // A concurrent attempt is sending this frame.
      results.push({ index: frame.index, state: 'unknown' });
      stopped = true;
      continue;
    }

    try {
      const storyId = await send(frame, prepared);
      await store.set(
        key,
        JSON.stringify({ state: 'done', storyId }),
        'PX',
        RUN_PROGRESS_TTL_MS
      );
      results.push({ index: frame.index, state: 'published', storyId });
    } catch (error) {
      stopped = true;
      if (isAmbiguous(error)) {
        results.push({ index: frame.index, state: 'unknown' });
        continue;
      }
      await store.del(key);
      results.push({
        index: frame.index,
        state: 'failed',
        error: storyErrorMessage(error),
        cause: error,
      });
    }
  }

  if (stopped) {
    throw new StorySeriesError(results);
  }

  for (const [position, result] of results.entries()) {
    await store.set(
      keys[position],
      JSON.stringify({ state: 'done', storyId: result.storyId }),
      'PX',
      COMPLETED_PROGRESS_TTL_MS
    );
  }
  return { storyIds: results.map((r) => r.storyId as number), results };
};
