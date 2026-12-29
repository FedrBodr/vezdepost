import {
  cookieName,
  languageCookieMaxAgeSeconds,
  languageSourceCookieName,
  normalizeLanguage,
} from './i18n.config';

const serializeCookie = (name: string, value: string, secure: boolean) =>
  [
    `${name}=${encodeURIComponent(value)}`,
    'Path=/',
    `Max-Age=${languageCookieMaxAgeSeconds}`,
    'SameSite=Lax',
    ...(secure ? ['Secure'] : []),
  ].join('; ');

export const serializeLanguageCookie = (
  language: string,
  secure: boolean
): string => serializeCookie(cookieName, normalizeLanguage(language), secure);

export const persistLanguageCookie = (language: string): void => {
  if (typeof document === 'undefined' || typeof window === 'undefined') {
    return;
  }

  const secure = window.location.protocol === 'https:';
  document.cookie = serializeLanguageCookie(language, secure);
  // the proxy never replaces a language chosen by the person
  document.cookie = serializeCookie(languageSourceCookieName, 'chosen', secure);
};

export const readLanguageCookie = (cookies: string): string | undefined => {
  const prefix = `${cookieName}=`;
  const entry = cookies
    .split(';')
    .map((part) => part.trim())
    .find((part) => part.startsWith(prefix));

  if (!entry) {
    return undefined;
  }
  try {
    return decodeURIComponent(entry.slice(prefix.length));
  } catch {
    // a malformed value must not stop i18n from starting
    return undefined;
  }
};

// The server sets <html lang>. When a page falls back to client rendering
// (for example after an SSR error) the attribute is empty, so the language
// cookie is the next source of truth instead of silently dropping to English.
export const resolveInitialLanguage = (
  documentLanguage: string | null | undefined,
  cookies: string
): string => normalizeLanguage(documentLanguage || readLanguageCookie(cookies));
