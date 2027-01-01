// How the person signed in last time in this browser, for the hint on the
// sign-in pages. Written by the Next proxy next to vz-returning; one word from
// the list below, never an address, a name or an id.
// The name must not contain "auth=": customFetch looks the session cookie up by it.
export const LOGIN_METHOD_COOKIE = 'vz-login-method';

/** Same values as the Prisma enum `Provider`, which the proxy cannot import. */
export const LOGIN_METHODS = [
  'LOCAL',
  'GITHUB',
  'GOOGLE',
  'APPLE',
  'FARCASTER',
  'WALLET',
  'GENERIC',
] as const;
export type LoginMethod = (typeof LOGIN_METHODS)[number];

export const parseLoginMethod = (value: unknown): LoginMethod | undefined =>
  LOGIN_METHODS.find((method) => method === value);

/**
 * The method of the account in a session token. The signature is NOT checked:
 * use the result only for the hint, never to decide about access.
 */
export const readLoginMethod = (token?: string): LoginMethod | undefined => {
  try {
    const payload = Buffer.from(
      (token || '').split('.')[1] || '',
      'base64url'
    ).toString('utf8');
    return parseLoginMethod(JSON.parse(payload)?.providerName);
  } catch {
    return undefined;
  }
};
