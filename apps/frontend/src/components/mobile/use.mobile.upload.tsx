'use client';

import { useCallback, useMemo } from 'react';
import i18next from '@gitroom/react/translation/i18next';
import { useFetch } from '@gitroom/helpers/utils/custom.fetch';
import {
  compressImage,
  sizeProblem,
  typeProblem,
} from '@gitroom/frontend/components/mobile/image.compression';
import { QuickPostMedia } from '@gitroom/frontend/components/mobile/quick.post.request';
import {
  cancelMedia,
  deleteMedia,
  processingErrorCode,
  ProcessedMedia,
  waitForMedia,
} from '@gitroom/react/helpers/wait.for.media';

const processingError = (code: string) => {
  switch (code) {
    case 'TOO_LARGE':
      return i18next.t(
        'mobile_upload_video_500mb',
        'The video is over 500 MB — shorten it or send it as MP4'
      );
    case 'TOO_LONG':
      return i18next.t(
        'mobile_upload_video_5min',
        'The video is longer than 5 minutes — shorten it or send it as MP4'
      );
    case 'INVALID':
      return i18next.t(
        'mobile_upload_video_damaged',
        'Could not read the video: the file is damaged'
      );
    case 'TOO_HEAVY':
      return i18next.t(
        'mobile_upload_video_too_heavy',
        'The video is too heavy: lower its resolution or length'
      );
    case 'INTERRUPTED':
      return i18next.t(
        'mobile_upload_video_interrupted',
        'The server restarted before it finished processing the video — upload it again'
      );
    case 'BUSY':
      return i18next.t(
        'mobile_upload_video_busy',
        'Many videos are being processed right now — try again in a few minutes'
      );
    default:
      return i18next.t(
        'mobile_upload_video_failed',
        'Could not process the video — try again or send it as MP4'
      );
  }
};

export type UploadPhase = 'sending' | 'saving' | 'processing';
export type UploadOptions = {
  /** `percent` is 0–100; it only moves while the file is being sent. */
  onPhase?: (phase: UploadPhase, percent: number) => void;
  onProcessing?: (mediaId: string) => void;
  signal?: AbortSignal;
};

const readyMedia = (data: ProcessedMedia): QuickPostMedia => {
  if (data.status === 'failed' || data.status === 'processing') {
    throw new Error(processingError(processingErrorCode(data.processingError)));
  }
  return { id: data.id, path: data.path };
};

/** Resolves to null the moment the signal fires; `work` cleans up after itself. */
const orCancelled = <T,>(work: Promise<T | null>, signal?: AbortSignal) =>
  signal
    ? Promise.race([
        work,
        new Promise<null>((resolve) =>
          signal.aborted
            ? resolve(null)
            : signal.addEventListener('abort', () => resolve(null), {
                once: true,
              })
        ),
      ])
    : work;

/**
 * `upload` compresses when useful, sends the file to the media library and
 * waits for the conversion of a MOV. `resume` waits for a conversion started
 * earlier. Aborting the signal cancels at any stage and resolves to null.
 */
export const useMobileUpload = () => {
  const fetch = useFetch();

  const convert = useCallback(
    async (data: ProcessedMedia, signal?: AbortSignal) => {
      const media = await waitForMedia(fetch, data, {
        isActive: () => !signal?.aborted,
      });
      return signal?.aborted ? null : readyMedia(media);
    },
    [fetch]
  );

  const send = useCallback(
    async (original: File, options: UploadOptions) => {
      const { onPhase, onProcessing, signal } = options;
      const unsupported = typeProblem(original);
      if (unsupported) {
        throw new Error(unsupported);
      }
      const file = await compressImage(original);
      const problem = sizeProblem(file);
      if (problem) {
        throw new Error(problem);
      }
      if (signal?.aborted) {
        return null;
      }

      const formData = new FormData();
      formData.append('file', file, file.name);
      // Once the last byte is out the server stores the file whatever we do:
      // tearing the request then would leave it in the library unnoticed.
      const transfer = new AbortController();
      const tear = () => transfer.abort();
      signal?.addEventListener('abort', tear);
      onPhase?.('sending', 0);
      const response = await fetch('/media/upload-simple', {
        method: 'POST',
        body: formData,
        signal: transfer.signal,
        onUploadProgress: ({ loaded, total }) => {
          if (signal?.aborted || !total) {
            return;
          }
          if (loaded < total) {
            onPhase?.('sending', Math.floor((loaded / total) * 100));
            return;
          }
          signal?.removeEventListener('abort', tear);
          onPhase?.('saving', 100);
        },
      }).catch((error) => {
        throw error instanceof TypeError
          ? new Error(
              i18next.t(
                'mobile_upload_connection_lost',
                'The connection was lost — add the file again'
              )
            )
          : error;
      });
      signal?.removeEventListener('abort', tear);
      if (!response.ok) {
        const body = await response.json().catch(() => ({}));
        throw new Error(
          typeof body?.message === 'string'
            ? body.message
            : i18next.t('mobile_upload_failed', 'Could not upload the file')
        );
      }

      const data: ProcessedMedia = await response.json();
      if (signal?.aborted) {
        void (data.status === 'processing' ? cancelMedia : deleteMedia)(
          fetch,
          data.id
        );
        return null;
      }
      if (data.status !== 'processing') {
        return readyMedia(data);
      }
      onPhase?.('processing', 100);
      onProcessing?.(data.id);
      return convert(data, signal);
    },
    [fetch, convert]
  );

  const upload = useCallback(
    (file: File, options: UploadOptions = {}) =>
      orCancelled(send(file, options), options.signal),
    [send]
  );

  const resume = useCallback(
    (mediaId: string, signal?: AbortSignal) =>
      orCancelled(
        convert({ id: mediaId, path: '', status: 'processing' }, signal),
        signal
      ),
    [convert]
  );

  return useMemo(() => ({ upload, resume }), [upload, resume]);
};
