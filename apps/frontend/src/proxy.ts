import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { getCookieUrlFromDomain } from '@gitroom/helpers/subdomain/subdomain.management';
import { internalFetch } from '@gitroom/helpers/utils/internal.fetch';
import {
  buildFirstTouch,
  FIRST_TOUCH_COOKIE,
  FIRST_TOUCH_MAX_AGE_SECONDS,
  serializeFirstTouch,
} from '@gitroom/helpers/utils/first.touch';
import {
  LOGIN_METHOD_COOKIE,
  readLoginMethod,
} from '@gitroom/helpers/utils/last.login.method';
import acceptLanguage from 'accept-language';
import {
  cookieName,
  fallbackLng,
  headerName,
  isSupportedLanguage,
  languageCookieMaxAgeSeconds,
  languages,
  LanguageSource,
  languageSourceCookieName,
} from '@gitroom/react/translation/i18n.config';
import {
  DESKTOP_COOKIE,
  isPhoneUserAgent,
  resolveMobileRedirect,
} from '@gitroom/frontend/components/mobile/mobile.detect';
import {
  resolveAnonymousEntry,
  RETURNING_COOKIE,
} from '@gitroom/frontend/components/mobile/mobile.entry';
acceptLanguage.languages(languages);

// The source is stored next to the language. Without a (valid) one the cookie
// dates from the time when a guess and a choice looked the same.
export const resolveProxyLanguage = (
  cookieLanguage: string | undefined,
  acceptLanguageHeader: string | null,
  {
    phone,
    requested,
    source,
    keepUnmarked,
  }: {
    phone?: boolean;
    requested?: string | null;
    source?: string;
    keepUnmarked?: boolean;
  } = {}
): { language: string; source?: LanguageSource } => {
  if (source === 'chosen' && isSupportedLanguage(cookieLanguage)) {
    return { language: cookieLanguage, source };
  }

  if (isSupportedLanguage(requested)) {
    return { language: requested, source: 'auto' };
  }

  const detected =
    acceptLanguage.get(acceptLanguageHeader || '') || fallbackLng;
  // English on a phone is mostly the factory setting, not a choice
  const guessed = phone && detected === fallbackLng ? 'ru' : detected;

  if (typeof cookieLanguage === 'undefined') {
    return { language: guessed, source: 'auto' };
  }

  if (!isSupportedLanguage(cookieLanguage)) {
    return { language: fallbackLng, source: 'auto' };
  }

  if (source === 'chosen' || source === 'auto') {
    return { language: cookieLanguage, source };
  }

  if (keepUnmarked) {
    return { language: cookieLanguage };
  }

  // a language the proxy would not have guessed was chosen by the person
  if (cookieLanguage !== detected && cookieLanguage !== guessed) {
    return { language: cookieLanguage, source: 'chosen' };
  }

  // the English guessed in the past becomes Russian, once: the mark stops it
  return {
    language: cookieLanguage === fallbackLng ? 'ru' : cookieLanguage,
    source: 'auto',
  };
};

// Remember where an anonymous visitor came from on their first request; the
// backend copies it onto the user at registration. Server-side, so content
// blockers that hide the visit from Metrika/PostHog do not affect it.
export const rememberFirstTouch = (
  request: NextRequest,
  response: NextResponse
) => {
  if (
    request.cookies.has(FIRST_TOUCH_COOKIE) ||
    request.cookies.has('auth') ||
    !process.env.FRONTEND_URL
  ) {
    return response;
  }

  response.cookies.set({
    name: FIRST_TOUCH_COOKIE,
    value: serializeFirstTouch(
      buildFirstTouch(
        'app',
        request.nextUrl,
        request.headers.get('referer'),
        new Date()
      )
    ),
    path: '/',
    domain: getCookieUrlFromDomain(process.env.FRONTEND_URL),
    maxAge: FIRST_TOUCH_MAX_AGE_SECONDS,
    sameSite: 'lax',
    // behind Caddy the proxy sees plain http; the public scheme is in FRONTEND_URL
    secure: process.env.FRONTEND_URL.startsWith('https:'),
    httpOnly: false,
  });
  return response;
};

// Lets a signed-out phone open sign-in instead of registration next time.
const rememberSignedIn = (request: NextRequest, response: NextResponse) => {
  if (!request.cookies.has('auth')) {
    return response;
  }

  response.cookies.set({
    name: RETURNING_COOKIE,
    value: '1',
    path: '/',
    maxAge: 60 * 60 * 24 * 365,
    sameSite: 'lax',
    // behind Caddy the proxy sees plain http; the public scheme is in FRONTEND_URL
    secure: !!process.env.FRONTEND_URL?.startsWith('https:'),
    httpOnly: true,
  });
  return response;
};

// Lets the sign-in pages remind how the person signed in here last time. Only
// a hint: the token is not verified, the backend still decides about access.
const rememberLoginMethod = (request: NextRequest, response: NextResponse) => {
  const method = readLoginMethod(request.cookies.get('auth')?.value);
  if (!method) {
    return response;
  }

  response.cookies.set({
    name: LOGIN_METHOD_COOKIE,
    value: method,
    path: '/',
    maxAge: 60 * 60 * 24 * 365,
    sameSite: 'lax',
    // behind Caddy the proxy sees plain http; the public scheme is in FRONTEND_URL
    secure: !!process.env.FRONTEND_URL?.startsWith('https:'),
    httpOnly: true,
  });
  return response;
};

const getAppHost = () => {
  try {
    return new URL(process.env.FRONTEND_URL || '').host;
  } catch {
    return '';
  }
};

export async function proxy(request: NextRequest) {
  return rememberLoginMethod(
    request,
    rememberSignedIn(
      request,
      rememberFirstTouch(request, await routeRequest(request))
    )
  );
}

async function routeRequest(request: NextRequest) {
  const nextUrl = request.nextUrl;
  const authCookie =
    request.cookies.get('auth') ||
    request.headers.get('auth') ||
    nextUrl.searchParams.get('loggedAuth');
  const mobileEnabled = process.env.MOBILE_ROUTE_ENABLED === 'true';
  const source = request.cookies.get(languageSourceCookieName)?.value;
  const { language: lng, source: lngSource } = resolveProxyLanguage(
    request.cookies.get(cookieName)?.value,
    request.headers.get('Accept-Language') ||
      request.headers.get('accept-language'),
    // the consent screen serves users of outside clients from all over the world
    nextUrl.pathname.startsWith('/oauth/authorize')
      ? { source, keepUnmarked: true }
      : {
          source,
          phone:
            mobileEnabled &&
            isPhoneUserAgent(request.headers.get('user-agent')),
          requested: nextUrl.searchParams.get('lang'),
        }
  );

  const requestHeaders = new Headers(request.headers);
  requestHeaders.set(headerName, lng);

  const topResponse = NextResponse.next({
    request: {
      headers: requestHeaders,
    },
  });

  const languageCookie = {
    path: '/',
    maxAge: languageCookieMaxAgeSeconds,
    sameSite: 'lax' as const,
    secure: nextUrl.protocol === 'https:',
    httpOnly: false,
  };
  topResponse.cookies.set({ name: cookieName, value: lng, ...languageCookie });
  if (lngSource) {
    topResponse.cookies.set({
      name: languageSourceCookieName,
      value: lngSource,
      ...languageCookie,
    });
  }

  if (nextUrl.pathname.startsWith('/modal/') && !authCookie) {
    return NextResponse.redirect(new URL(`/auth/login-required`, nextUrl.href));
  }

  if (
    nextUrl.pathname.startsWith('/uploads/') ||
    nextUrl.pathname.startsWith('/p/') ||
    nextUrl.pathname.startsWith('/provider/') ||
    nextUrl.pathname.startsWith('/icons/') ||
    // the consent screen of MCP / OAuth clients handles signed-out visitors
    // itself (sign in and come back, or connect a self-hosted instance)
    nextUrl.pathname.startsWith('/oauth/authorize')
  ) {
    return topResponse;
  }

  if (
    nextUrl.pathname.startsWith('/integrations/social/') &&
    nextUrl.href.indexOf('state=login') === -1
  ) {
    return topResponse;
  }

  // If the URL is logout, delete the cookie and redirect to login
  if (nextUrl.href.indexOf('/auth/logout') > -1) {
    const response = NextResponse.redirect(
      new URL('/auth/login', nextUrl.href)
    );
    response.cookies.set('auth', '', {
      path: '/',
      ...(!process.env.NOT_SECURED
        ? {
            secure: true,
            httpOnly: true,
            sameSite: false,
          }
        : {}),
      maxAge: -1,
      domain: getCookieUrlFromDomain(process.env.FRONTEND_URL!),
    });
    return response;
  }

  if (
    nextUrl.pathname.startsWith('/auth/register') &&
    process.env.DISABLE_REGISTRATION === 'true'
  ) {
    return NextResponse.redirect(new URL('/auth/login', nextUrl.href));
  }

  const org = nextUrl.searchParams.get('org');
  const url = new URL(nextUrl).search;
  if (!nextUrl.pathname.startsWith('/auth') && !authCookie) {
    const providers = ['google', 'settings'];
    // by path and code: a utm tag or a bookmark is not a return from a service
    const findIndex = nextUrl.searchParams.get('code')
      ? providers.find((p) => nextUrl.pathname.indexOf(p) > -1)
      : undefined;
    const additional = !findIndex
      ? ''
      : (url.indexOf('?') > -1 ? '&' : '?') +
        `provider=${(findIndex === 'settings'
          ? process.env.POSTIZ_GENERIC_OAUTH
            ? 'generic'
            : 'github'
          : findIndex
        ).toUpperCase()}`;
    const entry = findIndex
      ? '/auth'
      : resolveAnonymousEntry({
          pathname: nextUrl.pathname,
          searchParams: nextUrl.searchParams,
          appHost: getAppHost(),
          referer: request.headers.get('referer'),
          userAgent: request.headers.get('user-agent'),
          returning: request.cookies.has(RETURNING_COOKIE),
          invited: request.cookies.has('org'),
          enabled: mobileEnabled,
        });
    return NextResponse.redirect(
      new URL(`${entry}${url}${additional}`, nextUrl.href)
    );
  }

  // A link from the mail sets a password whether or not somebody is signed in
  if (/^\/auth\/forgot(\/[^/]*)?$/.test(nextUrl.pathname) && authCookie) {
    return topResponse;
  }

  // If the url is /auth and the cookie exists, redirect to /
  if (nextUrl.pathname.startsWith('/auth') && authCookie) {
    return NextResponse.redirect(new URL(`/${url}`, nextUrl.href));
  }
  if (nextUrl.pathname.startsWith('/auth') && !authCookie) {
    if (org) {
      const redirect = NextResponse.redirect(new URL(`/`, nextUrl.href));
      redirect.cookies.set('org', org, {
        ...(!process.env.NOT_SECURED
          ? {
              path: '/',
              secure: true,
              httpOnly: true,
              sameSite: false,
              domain: getCookieUrlFromDomain(process.env.FRONTEND_URL!),
            }
          : {}),
        expires: new Date(Date.now() + 15 * 60 * 1000),
      });
      return redirect;
    }
    return topResponse;
  }
  try {
    if (org) {
      const { id } = await (
        await internalFetch('/user/join-org', {
          body: JSON.stringify({
            org,
          }),
          method: 'POST',
        })
      ).json();
      const redirect = NextResponse.redirect(
        new URL(`/?added=true`, nextUrl.href)
      );
      if (id) {
        redirect.cookies.set('showorg', id, {
          ...(!process.env.NOT_SECURED
            ? {
                path: '/',
                secure: true,
                httpOnly: true,
                sameSite: false,
                domain: getCookieUrlFromDomain(process.env.FRONTEND_URL!),
              }
            : {}),
          expires: new Date(Date.now() + 15 * 60 * 1000),
        });
      }
      return redirect;
    }
    if (nextUrl.pathname === '/') {
      const home = new URL(
        !!process.env.IS_GENERAL ? '/launches' : `/analytics`,
        nextUrl.href
      );
      const requested = nextUrl.searchParams.get('lang');
      if (isSupportedLanguage(requested)) {
        home.searchParams.set('lang', requested);
      }
      return NextResponse.redirect(home);
    }

    const mobileTarget = resolveMobileRedirect({
      pathname: nextUrl.pathname,
      search: nextUrl.search,
      userAgent: request.headers.get('user-agent'),
      desktopCookie: request.cookies.get(DESKTOP_COOKIE)?.value,
      enabled: mobileEnabled,
    });
    if (mobileTarget) {
      return NextResponse.redirect(new URL(mobileTarget, nextUrl.href));
    }

    return topResponse;
  } catch (err) {
    console.log('err', err);
    return NextResponse.redirect(new URL('/auth/logout', nextUrl.href));
  }
}

// See "Matching Paths" below to learn more
export const config = {
  // icons/ are public files: a late answer with the language cookies would undo
  // the language just picked in the menu that shows them.
  // m/share receives multipart uploads; the proxy's body clone is capped at
  // 10 MB, so that route handler checks auth itself.
  matcher: '/((?!api/|_next/|_static/|_vercel|icons/|m/share|[\\w-]+\\.\\w+).*)',
};
