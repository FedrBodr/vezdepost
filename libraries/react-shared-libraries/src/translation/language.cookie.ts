import {
  cookieName,
  languageCookieMaxAgeSeconds,
  normalizeLanguage,
} from './i18n.config';

export const serializeLanguageCookie = (
  language: string,
  secure: boolean
): string =>
  [
    `${cookieName}=${encodeURIComponent(normalizeLanguage(language))}`,
    'Path=/',
    `Max-Age=${languageCookieMaxAgeSeconds}`,
    'SameSite=Lax',
    ...(secure ? ['Secure'] : []),
  ].join('; ');

export const persistLanguageCookie = (language: string): void => {
  if (typeof document === 'undefined' || typeof window === 'undefined') {
    return;
  }

  document.cookie = serializeLanguageCookie(
    language,
    window.location.protocol === 'https:'
  );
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
