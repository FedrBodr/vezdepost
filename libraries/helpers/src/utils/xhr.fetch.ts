export type UploadProgress = { loaded: number; total: number };
export type UploadRequestInit = RequestInit & {
  onUploadProgress?: (progress: UploadProgress) => void;
  /**
   * Give the answer back even when the app has dealt with it by a dialog of its
   * own (payment, trial). Without it such a request never settles.
   */
  alwaysAnswer?: boolean;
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

// These statuses must not carry a body, even an empty one.
const toResponse = (xhr: XMLHttpRequest) =>
  new Response(
    [204, 205, 304].includes(xhr.status) ? null : xhr.responseText,
    {
      status: xhr.status,
      statusText: xhr.statusText,
      headers: parseHeaders(xhr.getAllResponseHeaders()),
    }
  );

/**
 * fetch over XMLHttpRequest: the only way to see how much has been sent.
 *
 * Meant for sending a file and reading a JSON or text answer. A binary answer
 * comes out damaged; `redirect`, `cache`, `keepalive` and `credentials: 'omit'`
 * are ignored; `url` and `redirected` of the answer are not filled in.
 */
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
    xhr.onload = settle(() => {
      try {
        resolve(toResponse(xhr));
      } catch {
        // an error thrown in an event handler would leave the request pending
        reject(new TypeError('Failed to fetch'));
      }
    });
    xhr.onerror = settle(() => reject(new TypeError('Failed to fetch')));
    xhr.onabort = settle(() => reject(abortError()));
    signal?.addEventListener('abort', abort);
    xhr.send((init.body as XMLHttpRequestBodyInit) ?? null);
  });
