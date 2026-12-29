export type UploadProgress = { loaded: number; total: number };
export type UploadRequestInit = RequestInit & {
  onUploadProgress?: (progress: UploadProgress) => void;
};

const abortError = () =>
  new DOMException('The operation was aborted.', 'AbortError');

const parseHeaders = (raw: string) => {
  const headers = new Headers();
  for (const line of raw.trim().split(/\r?\n/)) {
    const colon = line.indexOf(':');
    if (colon > 0) {
      headers.append(line.slice(0, colon).trim(), line.slice(colon + 1).trim());
    }
  }
  return headers;
};

/** fetch over XMLHttpRequest: the only way to see how much has been sent. */
export const xhrFetch = (url: string, init: UploadRequestInit) =>
  new Promise<Response>((resolve, reject) => {
    const { signal, onUploadProgress } = init;
    if (signal?.aborted) {
      reject(abortError());
      return;
    }
    const xhr = new XMLHttpRequest();
    const abort = () => xhr.abort();
    const settle = (finish: () => void) => () => {
      signal?.removeEventListener('abort', abort);
      finish();
    };
    xhr.open(init.method || 'GET', url);
    xhr.withCredentials = init.credentials === 'include';
    new Headers(init.headers).forEach((value, name) =>
      xhr.setRequestHeader(name, value)
    );
    xhr.upload.onprogress = ({ loaded, total }) =>
      onUploadProgress?.({ loaded, total });
    xhr.onload = settle(() =>
      resolve(
        new Response(
          // These statuses must not carry a body, even an empty one.
          [204, 205, 304].includes(xhr.status) ? null : xhr.responseText,
          {
            status: xhr.status,
            statusText: xhr.statusText,
            headers: parseHeaders(xhr.getAllResponseHeaders()),
          }
        )
      )
    );
    xhr.onerror = settle(() => reject(new TypeError('Failed to fetch')));
    xhr.onabort = settle(() => reject(abortError()));
    signal?.addEventListener('abort', abort);
    xhr.send((init.body as XMLHttpRequestBodyInit) ?? null);
  });
