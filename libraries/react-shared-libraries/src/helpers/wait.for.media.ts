const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export type ProcessedMedia = {
  id: string;
  name?: string;
  path: string;
  status?: string;
  processingError?: string | null;
};

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

// Repeats the request while the network or the server fails; a 4xx is an answer
const insist = async (
  fetch: Fetch,
  url: string,
  method: string,
  interval: number
) => {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const response = await fetch(url, { method });
      if (response.ok || response.status < 500) {
        return response;
      }
    } catch (err) {
      // offline; one more try
    }
    await sleep(interval);
  }
};

// Takes an upload nobody wants out of the media library
export const deleteMedia = (fetch: Fetch, id: string, interval = 2000) =>
  insist(fetch, `/media/${id}`, 'DELETE', interval);

// Without this the server would go on converting a video nobody waits for. One
// that was finished at the moment of the cancel is deleted, unless a post has it
export const cancelMedia = async (
  fetch: Fetch,
  id: string,
  interval = 2000
) => {
  const response = await insist(
    fetch,
    `/media/${id}/cancel`,
    'POST',
    interval
  );
  if (response?.status !== 409) {
    return;
  }
  const body = await response.json().catch((): null => null);
  if (body?.reason === 'finished') {
    await deleteMedia(fetch, id, interval);
  }
};

// Polls an uploaded media until the server is done with it. Returns the last
// known record: it is still "processing" when the wait was given up. Turning
// isActive off is the user cancelling: the server drops the media as well.
export const waitForMedia = async <T extends ProcessedMedia>(
  fetch: Fetch,
  saved: T,
  options: {
    interval?: number;
    maxWait?: number;
    maxFailures?: number;
    isActive?: () => boolean;
  } = {}
): Promise<T> => {
  const {
    interval = 2000,
    maxWait = 45 * 60 * 1000,
    // a phone changes networks and wakes up from sleep in the middle of this
    maxFailures = 30,
    isActive = () => true,
  } = options;
  const deadline = Date.now() + maxWait;
  let failures = 0;
  let media = saved;
  while (
    media.status === 'processing' &&
    isActive() &&
    Date.now() < deadline &&
    failures < maxFailures
  ) {
    await sleep(interval);

    try {
      const response = await (await fetch(`/media/${saved.id}/status`)).json();
      // a 4xx body has no status; treat it like a failed poll
      if (!response?.status) {
        throw new Error(response?.message || 'Media not found');
      }
      media = response;
      failures = 0;
    } catch (err) {
      failures++;
    }
  }

  if (media.status !== 'failed' && !isActive()) {
    // not awaited: the uploader is free again whatever the network does
    cancelMedia(fetch, saved.id, interval);
  }

  return media;
};

// The server prefixes a failed conversion with its code: "TOO_LONG: ..."
export const processingErrorCode = (error?: string | null) =>
  error?.match(/^([A-Z_]+):/)?.[1] || '';
