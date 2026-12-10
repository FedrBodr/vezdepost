import { GenerateAuthUrlResponse } from '@gitroom/nestjs-libraries/integrations/social/social.integrations.interface';
import { makeSecureId } from '@gitroom/nestjs-libraries/services/make.secure.id';
import { createHash, randomBytes } from 'crypto';
import {
  BadBody,
  Disconnect,
  redactTokens,
  RefreshToken,
} from '../social.abstract';
import { parseVkPositiveIntegerId, unwrapVkResponse } from './vk.response';

export type VkIdentifier = 'vk' | 'vk-group';

type VkFetcher = (url: string, options?: RequestInit) => Promise<Response>;

type VkOAuthTokens = {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
};

type VkUserInfo = {
  id: string;
  firstName: string;
  lastName: string;
  avatar: string;
};

export type VkUserOAuthResult = {
  userId: string;
  name: string;
  username: string;
  picture: string;
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
};

// Stored token lifetime is shortened so the scheduled refresh runs while the
// access token is still valid and a temporary VK ID failure can be retried.
const REFRESH_AHEAD_SECONDS = 600;

// A failed refresh is retried after these delays. VK ID rejections are retried
// too: a rejected request doesn't spend the refresh token, and VK ID has
// rejected tokens it accepted again later. Only a rejection that outlasts the
// retries is definitive; anything else is reported as transient.
const REFRESH_RETRY_DELAYS_MS = [2000, 10000, 30000];

// OAuth error codes that say "try again later" (RFC 6749 + RFC 8628); any
// other OAuth error VK ID returns is a rejection of the request itself
const TRANSIENT_OAUTH_ERRORS = new Set([
  'temporarily_unavailable',
  'server_error',
  'slow_down',
]);

export class VkTransientRefreshError extends Error {
  readonly transient = true;

  constructor(cause: string) {
    super(`VK ID refresh failed after retries: ${cause}`);
    this.name = 'VkTransientRefreshError';
  }
}

const oauthEndpoint = 'https://id.vk.com/oauth2/auth';
const userInfoEndpoint = 'https://id.vk.com/oauth2/user_info';

const badResponse = (method: string, detail: string): never => {
  throw new BadBody(
    'vk',
    '{}',
    {} as BodyInit,
    `VK ${method} returned ${detail}`
  );
};

const unwrapPayload = <T>(
  payload: unknown,
  method: string,
  status?: number
): T => {
  // VK ID OAuth endpoints report failures as {"error": "invalid_grant", ...}
  // rather than the VK API envelope; keep only the error code.
  const oauthError =
    payload && typeof payload === 'object'
      ? (payload as { error?: unknown }).error
      : undefined;
  if (typeof oauthError === 'string') {
    const code = /^[a-z_]{1,64}$/.test(oauthError)
      ? oauthError
      : 'unknown_error';
    throw new BadBody(
      'vk',
      JSON.stringify({ error: code }),
      {} as BodyInit,
      `VK ${method} failed with ${code}`,
      status
    );
  }

  if (
    payload &&
    typeof payload === 'object' &&
    ('response' in payload || 'error' in payload)
  ) {
    return unwrapVkResponse<T>(payload, method);
  }

  return unwrapVkResponse<T>({ response: payload }, method);
};

const parseDeviceBoundValue = (value: unknown, field: string) => {
  if (typeof value !== 'string') {
    return badResponse('oauth2/auth', `invalid ${field} or device ID`);
  }
  const [secret, deviceId] = value.split('&&&&');
  if (!secret.trim() || !deviceId || !deviceId.trim()) {
    return badResponse('oauth2/auth', `invalid ${field} or device ID`);
  }
  return { secret, deviceId };
};

const parseOAuthTokens = (payload: unknown): VkOAuthTokens => {
  if (!payload || typeof payload !== 'object') {
    badResponse('oauth2/auth', 'invalid token fields');
  }

  const value = payload as Record<string, unknown>;
  const accessToken = value.access_token;
  const refreshToken = value.refresh_token;
  const expiresIn = value.expires_in;
  if (
    typeof accessToken !== 'string' ||
    !accessToken.trim() ||
    typeof refreshToken !== 'string' ||
    !refreshToken.trim() ||
    typeof expiresIn !== 'number' ||
    !Number.isFinite(expiresIn) ||
    !Number.isInteger(expiresIn) ||
    expiresIn <= 0
  ) {
    return badResponse('oauth2/auth', 'invalid token fields');
  }

  return {
    accessToken,
    refreshToken,
    expiresIn,
  };
};

const parseUserInfo = (payload: unknown): VkUserInfo => {
  if (!payload || typeof payload !== 'object') {
    badResponse('oauth2/user_info', 'invalid user');
  }

  const user = (payload as Record<string, unknown>).user;
  if (!user || typeof user !== 'object') {
    badResponse('oauth2/user_info', 'invalid user');
  }

  const value = user as Record<string, unknown>;
  const firstName = value.first_name;
  const lastName = value.last_name;
  const avatar = value.avatar;
  const id = parseVkPositiveIntegerId(
    value.user_id,
    'oauth2/user_info',
    'user ID'
  );
  if (
    typeof firstName !== 'string' ||
    !firstName ||
    typeof lastName !== 'string' ||
    !lastName ||
    (avatar !== undefined && typeof avatar !== 'string')
  ) {
    return badResponse('oauth2/user_info', 'invalid user');
  }

  return {
    id,
    firstName,
    lastName,
    avatar: typeof avatar === 'string' ? avatar : '',
  };
};

export const buildVkRedirectUri = (identifier: VkIdentifier): string =>
  `${
    process?.env.FRONTEND_URL?.indexOf('https') == -1
      ? `https://redirectmeto.com/${process?.env.FRONTEND_URL}`
      : `${process?.env.FRONTEND_URL}`
  }/integrations/social/${identifier}`;

export const generateVkAuthUrl = (input: {
  identifier: VkIdentifier;
  scopes: string[];
}): GenerateAuthUrlResponse => {
  const state = makeSecureId(32);
  const codeVerifier = randomBytes(64).toString('base64url');
  const challenge = createHash('sha256')
    .update(codeVerifier)
    .digest('base64url');

  return {
    url:
      'https://id.vk.com/authorize' +
      `?response_type=code` +
      `&client_id=${process.env.VK_ID}` +
      `&code_challenge_method=S256` +
      `&code_challenge=${challenge}` +
      `&redirect_uri=${encodeURIComponent(
        buildVkRedirectUri(input.identifier)
      )}` +
      `&state=${state}` +
      `&scope=${encodeURIComponent(input.scopes.join(' '))}`,
    codeVerifier,
    state,
  };
};

const requestTokens = async (input: {
  body: FormData;
  fetcher: VkFetcher;
}): Promise<VkOAuthTokens> => {
  const res = await input.fetcher(oauthEndpoint, {
    method: 'POST',
    body: input.body,
  });
  // A fetcher that hands back a non-2xx response must not lose its status:
  // the refresh failure is classified by it before the OAuth error code
  const status =
    typeof res.status === 'number' && (res.status < 200 || res.status > 299)
      ? res.status
      : undefined;
  const httpFailure = () =>
    new BadBody(
      'vk',
      '{}',
      {} as BodyInit,
      `VK oauth2/auth failed with HTTP ${status}`,
      status
    );
  let payload: unknown;
  try {
    payload = await res.json();
  } catch (error) {
    throw status ? httpFailure() : error;
  }
  if (
    status &&
    !(
      payload &&
      typeof payload === 'object' &&
      typeof (payload as { error?: unknown }).error === 'string'
    )
  ) {
    throw httpFailure();
  }
  return parseOAuthTokens(
    unwrapPayload<unknown>(payload, 'oauth2/auth', status)
  );
};

const requestUser = async (input: {
  accessToken: string;
  fetcher: VkFetcher;
}): Promise<VkUserInfo> => {
  const formData = new FormData();
  formData.append('client_id', process.env.VK_ID!);
  formData.append('access_token', input.accessToken);

  return parseUserInfo(
    unwrapPayload<unknown>(
      await (
        await input.fetcher(userInfoEndpoint, {
          method: 'POST',
          body: formData,
        })
      ).json(),
      'oauth2/user_info'
    )
  );
};

const asUserOAuthResult = (
  tokens: VkOAuthTokens,
  user: VkUserInfo,
  deviceId: string
): VkUserOAuthResult => ({
  userId: user.id,
  name: user.firstName + ' ' + user.lastName,
  username: user.firstName.toLowerCase(),
  picture: user.avatar,
  accessToken: tokens.accessToken,
  refreshToken: tokens.refreshToken + '&&&&' + deviceId,
  expiresIn: refreshAheadExpiresIn(tokens.expiresIn),
});

const refreshAheadExpiresIn = (expiresIn: number) =>
  expiresIn > REFRESH_AHEAD_SECONDS * 2
    ? expiresIn - REFRESH_AHEAD_SECONDS
    : expiresIn;

// Classified by the HTTP status first, whatever OAuth code the body carries:
// 429, 5xx and network failures leave the refresh token usable (transient);
// any other 4xx is a rejection. Only a response without a status (VK ID
// answers OAuth errors with HTTP 200) falls back to the OAuth error code: it
// is definitive unless the code is one of the explicitly temporary ones.
const isDefinitiveRefreshFailure = (error: unknown) => {
  if (error instanceof RefreshToken || error instanceof Disconnect) {
    return true;
  }
  if (!(error instanceof BadBody)) {
    return false;
  }
  const status = (error.details?.[0] as { status?: unknown } | undefined)
    ?.status;
  if (typeof status === 'number') {
    return status >= 400 && status < 500 && status !== 429;
  }
  const code = vkOAuthErrorCode(error);
  return !!code && !TRANSIENT_OAUTH_ERRORS.has(code);
};

const vkOAuthErrorCode = (error: BadBody) =>
  /(?:\bfailed with |"error"\s*:\s*")([a-z_]{1,64})\b/.exec(
    `${error.message} ${vkOAuthErrorJson(error)}`
  )?.[1];

const vkOAuthErrorJson = (error: BadBody) => {
  const json = (error.details?.[0] as { json?: unknown } | undefined)?.json;
  return typeof json === 'string' ? json : '';
};

// Names the VK ID error code in the refresh failure notification, so a
// disconnect can be diagnosed after the container logs are gone
export const vkRefreshErrorMessage = (error: unknown): string | undefined => {
  const text =
    error instanceof BadBody
      ? `${error.message} ${vkOAuthErrorJson(error)}`
      : error instanceof VkTransientRefreshError
      ? error.message
      : '';
  const code = /\b(?:failed with |"error":")([a-z_]{1,64})\b/.exec(text)?.[1];
  return code ? `(VK ID: ${code})` : undefined;
};

// Names the HTTP status and the VK ID response (without tokens), so a refresh
// that failed after the retries can be diagnosed from the logs
const describeFailure = (error: unknown) => {
  if (!(error instanceof Error)) {
    return 'unknown error';
  }
  const details =
    error instanceof BadBody
      ? (error.details?.[0] as { json?: unknown; status?: unknown } | undefined)
      : undefined;
  const status =
    typeof details?.status === 'number' ? ` HTTP ${details.status}` : '';
  const response =
    typeof details?.json === 'string' && details.json && details.json !== '{}'
      ? ` response=${redactTokens(details.json.replace(/\s+/g, ' ')).slice(
          0,
          300
        )}`
      : '';
  return `${error.name}: ${redactTokens(error.message)}${status}${response}`;
};

const sleepMs = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

export const authenticateVkUser = async (input: {
  identifier: VkIdentifier;
  code: string;
  codeVerifier: string;
  fetcher: VkFetcher;
}): Promise<VkUserOAuthResult> => {
  const { secret: code, deviceId } = parseDeviceBoundValue(
    input.code,
    'authorization code'
  );
  const formData = new FormData();
  formData.append('client_id', process.env.VK_ID!);
  formData.append('grant_type', 'authorization_code');
  formData.append('code_verifier', input.codeVerifier);
  formData.append('device_id', deviceId);
  formData.append('code', code);
  formData.append('redirect_uri', buildVkRedirectUri(input.identifier));

  const tokens = await requestTokens({
    body: formData,
    fetcher: input.fetcher,
  });
  const user = await requestUser({
    accessToken: tokens.accessToken,
    fetcher: input.fetcher,
  });
  return asUserOAuthResult(tokens, user, deviceId);
};

export const refreshVkUser = async (input: {
  refresh: string;
  scopes: string[];
  fetcher: VkFetcher;
  sleep?: (ms: number) => Promise<void>;
}): Promise<VkUserOAuthResult> => {
  const { secret: refreshToken, deviceId } = parseDeviceBoundValue(
    input.refresh,
    'refresh token'
  );
  const sleep = input.sleep ?? sleepMs;
  const refreshBody = () => {
    const formData = new FormData();
    formData.append('grant_type', 'refresh_token');
    formData.append('refresh_token', refreshToken);
    formData.append('client_id', process.env.VK_ID!);
    formData.append('device_id', deviceId);
    formData.append('state', makeSecureId(32));
    formData.append('scope', input.scopes.join(' '));
    return formData;
  };

  let tokens: VkOAuthTokens | undefined;
  for (let attempt = 0; !tokens; attempt++) {
    try {
      tokens = await requestTokens({
        body: refreshBody(),
        fetcher: input.fetcher,
      });
    } catch (error) {
      // An HTTP 401 from VK ID, or a success payload without usable tokens
      // (VK ID accepted the request, so the old token is spent): not retried
      if (
        error instanceof RefreshToken ||
        (error instanceof BadBody &&
          error.message.startsWith('VK oauth2/auth returned '))
      ) {
        throw error;
      }
      if (attempt >= REFRESH_RETRY_DELAYS_MS.length) {
        if (isDefinitiveRefreshFailure(error)) {
          throw error;
        }
        throw new VkTransientRefreshError(describeFailure(error));
      }
      await sleep(REFRESH_RETRY_DELAYS_MS[attempt]);
    }
  }

  // The old refresh token is already spent: a failed profile lookup must not
  // drop the rotated pair, so the profile is best-effort here.
  const user = await requestUser({
    accessToken: tokens.accessToken,
    fetcher: input.fetcher,
  }).catch(
    (): VkUserInfo => ({
      id: '',
      firstName: '',
      lastName: '',
      avatar: '',
    })
  );
  return asUserOAuthResult(tokens, user, deviceId);
};
