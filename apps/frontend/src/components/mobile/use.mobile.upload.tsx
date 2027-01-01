'use client';

import { useCallback, useMemo } from 'react';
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

const PROCESSING_ERRORS: Record<string, string> = {
  TOO_LARGE: 'Видео больше 500 МБ — сократите его или пришлите в формате MP4',
  TOO_LONG: 'Видео длиннее 5 минут — сократите его или пришлите в формате MP4',
  INVALID: 'Не удалось прочитать видео: файл повреждён',
  TOO_HEAVY: 'Ролик слишком тяжёлый: уменьшите разрешение или длину',
  INTERRUPTED:
    'Сервер перезапустился и не успел обработать видео — загрузите его ещё раз',
  BUSY: 'Сейчас обрабатывается много видео — попробуйте через несколько минут',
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
    throw new Error(
      PROCESSING_ERRORS[processingErrorCode(data.processingError)] ||
        'Не удалось обработать видео — попробуйте ещё раз или пришлите MP4'
    );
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
          ? new Error('Связь прервалась — добавьте файл ещё раз')
          : error;
      });
      signal?.removeEventListener('abort', tear);
      if (!response.ok) {
        const body = await response.json().catch(() => ({}));
        throw new Error(
          typeof body?.message === 'string'
            ? body.message
            : 'Не удалось загрузить файл'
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
