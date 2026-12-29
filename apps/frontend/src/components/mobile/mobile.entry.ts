import { isPhoneUserAgent } from '@gitroom/frontend/components/mobile/mobile.detect';

/** Set for a year on every signed-in response: this browser has an account. */
export const RETURNING_COOKIE = 'vz-returning';

const isForeignReferer = (referer: string | null, appHost: string) => {
  if (!referer) {
    return false;
  }
  try {
    return new URL(referer).host !== appHost;
  } catch {
    return false;
  }
};

/**
 * Where a signed-out visitor goes. Phones only: whoever followed a link gets
 * registration, everyone else gets sign-in. The first matching rule wins.
 */
export const resolveAnonymousEntry = ({
  pathname,
  searchParams,
  appHost,
  referer,
  userAgent,
  returning,
  invited,
  enabled,
}: {
  pathname: string;
  searchParams: URLSearchParams;
  /** Host of FRONTEND_URL: behind Caddy the request may carry another one. */
  appHost: string;
  referer: string | null;
  userAgent: string | null | undefined;
  returning: boolean;
  invited: boolean;
  enabled: boolean;
}): '/auth' | '/auth/login' => {
  if (!enabled || !isPhoneUserAgent(userAgent)) {
    return '/auth';
  }
  if (invited || searchParams.has('org')) {
    return '/auth';
  }
  if (returning) {
    return '/auth/login';
  }
  if ([...searchParams.keys()].some((key) => key.startsWith('utm_'))) {
    return '/auth';
  }
  if (pathname === '/' && isForeignReferer(referer, appHost)) {
    return '/auth';
  }
  return '/auth/login';
};
