import { sign, verify, SignOptions, JwtPayload } from 'jsonwebtoken';
import { hashSync, compareSync } from 'bcrypt';
import crypto from 'crypto';
// @ts-ignore
import EVP_BytesToKey from 'evp_bytestokey';
const algorithm = 'aes-256-cbc';
const { keyLength, ivLength } = crypto.getCipherInfo(algorithm);

function deriveLegacyKeyIv(secret: string) {
  const { keyLength, ivLength } = crypto.getCipherInfo(algorithm); // 32, 16
  const pass = Buffer.isBuffer(secret) ? secret : Buffer.from(secret ?? '', 'utf8');

  // evp_bytestokey: key length in **bits**, IV length in **bytes**
  const { key, iv } = EVP_BytesToKey(pass, null, keyLength * 8, ivLength, 'md5');

  if (key.length !== keyLength || iv.length !== ivLength) {
    throw new Error(`Derived wrong sizes (key=${key.length}, iv=${iv.length})`);
  }
  return { key, iv };
}

export function decrypt_legacy_using_IV(hexCiphertext: string) {
  const { key, iv } = deriveLegacyKeyIv(process.env.JWT_SECRET);
  const decipher = crypto.createDecipheriv(algorithm, key, iv);
  const out = Buffer.concat([decipher.update(hexCiphertext, 'hex'), decipher.final()]);
  return out.toString('utf8');
}

export function encrypt_legacy_using_IV(utf8Plaintext: string) {
  const { key, iv } = deriveLegacyKeyIv(process.env.JWT_SECRET);
  const cipher = crypto.createCipheriv(algorithm, key, iv);
  const out = Buffer.concat([cipher.update(utf8Plaintext, 'utf8'), cipher.final()]);
  return out.toString('hex');
}
// Matches the lifetime of the `auth` cookie set on login.
export const SESSION_TTL_SECONDS = 60 * 60 * 24 * 365;
const SESSION_TYPE = 'session';

// Every token kind gets its own key derived from JWT_SECRET, so a token minted
// for one purpose (or any other JWT signed with JWT_SECRET itself) never
// verifies as another kind, whatever its payload holds.
const keyFor = (purpose: string) =>
  crypto
    .createHmac('sha256', process.env.JWT_SECRET!)
    .update(`postiz:${purpose}`)
    .digest('hex');

// Claims jsonwebtoken manages itself (and secrets) are never copied into a new token
const MANAGED_CLAIMS = ['iat', 'exp', 'nbf', 'typ', 'purpose', 'password'];
const stripClaims = (value: object) =>
  Object.fromEntries(
    Object.entries(value).filter(([key]) => !MANAGED_CLAIMS.includes(key))
  );

// Channel credentials: enc:v1:<key fingerprint>:<base64url(nonce | tag | text)>.
// The prefix tells them from a value saved without it, which is read as it is.
const SEALED_PREFIX = 'enc:';
const SEALED_VERSION = 'enc:v1:';
const SEALED_FORMAT = /^enc:v1:([0-9a-f]{8}):([A-Za-z0-9_-]+)$/;
const SECRET_KEY_BYTES = 32;
const NONCE_BYTES = 12;
const TAG_BYTES = 16;

export type IntegrationSecrets = {
  token: string;
  refreshToken: string | null;
  customInstanceDetails: string | null;
};
export const INTEGRATION_SECRET_FIELDS = [
  'token',
  'refreshToken',
  'customInstanceDetails',
] as const satisfies readonly (keyof IntegrationSecrets)[];

// A channel whose credentials are opened for a provider call. The mark exists
// only in the types: a provider call that gets a stored row does not compile.
declare const openedMark: unique symbol;
export type Opened<T> = T & { readonly [openedMark]: true };

export class SecretUnreadableError extends Error {
  constructor(field: string, fingerprint = 'unknown') {
    super(`Cannot read the channel credentials (${field}, key ${fingerprint})`);
    this.name = 'SecretUnreadableError';
  }
}

type SecretKeys = {
  source: 'INTEGRATION_SECRETS_KEYS' | 'JWT_SECRET';
  // fingerprint of the key that seals
  active: string;
  keys: Map<string, Buffer>;
};

const secretKeyFingerprint = (key: Buffer) =>
  crypto.createHash('sha256').update(key).digest('hex').slice(0, 8);

// "<base64 of 32 bytes>,<older key>,...": the first key seals, all of them open.
// Errors name the position only, never the value.
function parseSecretKeys(setting: string, jwtSecret: string): SecretKeys {
  const keys = new Map<string, Buffer>();
  for (const [index, part] of setting ? setting.split(',').entries() : []) {
    const key = Buffer.from(part.trim(), 'base64');
    // Buffer.from skips what is not base64, so compare the round trip
    if (
      key.length !== SECRET_KEY_BYTES ||
      key.toString('base64') !== part.trim()
    ) {
      throw new Error(
        `INTEGRATION_SECRETS_KEYS: key ${index + 1} is not base64 of 32 bytes`
      );
    }
    const fingerprint = secretKeyFingerprint(key);
    if (keys.has(fingerprint)) {
      throw new Error(`INTEGRATION_SECRETS_KEYS: key ${index + 1} is repeated`);
    }
    keys.set(fingerprint, key);
  }

  // Seals while there is no key of its own, and keeps opening after that
  if (jwtSecret) {
    const key = Buffer.from(
      crypto.hkdfSync(
        'sha256',
        jwtSecret,
        '',
        'postiz:integration-secrets',
        SECRET_KEY_BYTES
      )
    );
    keys.set(secretKeyFingerprint(key), key);
  }

  const [active] = keys.keys();
  if (!active) {
    throw new Error('Set INTEGRATION_SECRETS_KEYS or JWT_SECRET');
  }
  return {
    source: setting ? 'INTEGRATION_SECRETS_KEYS' : 'JWT_SECRET',
    active,
    keys,
  };
}

let parsedSecretKeys:
  | { setting: string; jwtSecret: string; result: SecretKeys }
  | undefined;

const sealedContext = (fingerprint: string, field: string) =>
  Buffer.from(`${SEALED_VERSION}${fingerprint}:Integration.${field}`);

export class AuthService {
  static hashPassword(password: string) {
    return hashSync(password, 10);
  }
  static comparePassword(password: string, hash: string) {
    return compareSync(password, hash);
  }
  static signJWT(value: object) {
    return sign(value, process.env.JWT_SECRET!);
  }
  static verifyJWT(token: string) {
    return verify(token, process.env.JWT_SECRET!);
  }

  static signSessionJWT(value: object) {
    return sign(
      { ...stripClaims(value), typ: SESSION_TYPE },
      keyFor(SESSION_TYPE),
      { expiresIn: SESSION_TTL_SECONDS }
    );
  }

  /** The payload of a valid, unexpired session token; throws for anything else. */
  static verifySessionJWT(token: string) {
    const payload = verify(token, keyFor(SESSION_TYPE), {
      algorithms: ['HS256'],
    }) as JwtPayload;
    if (
      !payload ||
      payload.typ !== SESSION_TYPE ||
      typeof payload.id !== 'string' ||
      typeof payload.exp !== 'number' ||
      'purpose' in payload ||
      'expires' in payload
    ) {
      throw new Error('Not a session token');
    }
    return payload as JwtPayload & { id: string };
  }

  static signPurposeJWT(
    purpose: string,
    value: object,
    expiresIn?: SignOptions['expiresIn']
  ) {
    return sign(
      { ...stripClaims(value), purpose },
      keyFor(purpose),
      expiresIn ? { expiresIn } : {}
    );
  }

  /** The payload of a valid token minted for `purpose`; throws for anything else. */
  static verifyPurposeJWT<T extends object>(purpose: string, token: string) {
    const payload = verify(token, keyFor(purpose), {
      algorithms: ['HS256'],
    }) as JwtPayload;
    if (!payload || payload.purpose !== purpose) {
      throw new Error('Invalid token purpose');
    }
    return payload as JwtPayload & T;
  }

  static fixedEncryption(value: string) {
    return encrypt_legacy_using_IV(value);
  }

  static fixedDecryption(hash: string) {
    return decrypt_legacy_using_IV(hash);
  }

  static secretKeys() {
    const setting = (process.env.INTEGRATION_SECRETS_KEYS || '').trim();
    const jwtSecret = process.env.JWT_SECRET || '';
    if (
      parsedSecretKeys?.setting !== setting ||
      parsedSecretKeys.jwtSecret !== jwtSecret
    ) {
      parsedSecretKeys = {
        setting,
        jwtSecret,
        result: parseSecretKeys(setting, jwtSecret),
      };
    }
    return parsedSecretKeys.result;
  }

  static isSealed(value?: string | null) {
    return !!value && value.startsWith(SEALED_PREFIX);
  }

  static sealSecret(
    value: string | null | undefined,
    field: keyof IntegrationSecrets
  ) {
    if (!value) {
      return value;
    }
    if (AuthService.isSealed(value)) {
      throw new Error(`The channel credentials (${field}) are already sealed`);
    }

    const { active, keys } = AuthService.secretKeys();
    const nonce = crypto.randomBytes(NONCE_BYTES);
    const cipher = crypto.createCipheriv('aes-256-gcm', keys.get(active), nonce, {
      authTagLength: TAG_BYTES,
    });
    cipher.setAAD(sealedContext(active, field));
    const text = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
    return `${SEALED_VERSION}${active}:${Buffer.concat([
      nonce,
      cipher.getAuthTag(),
      text,
    ]).toString('base64url')}`;
  }

  static openSecret(
    value: string | null | undefined,
    field: keyof IntegrationSecrets
  ) {
    if (!AuthService.isSealed(value)) {
      return value;
    }

    const [, fingerprint, encoded] = SEALED_FORMAT.exec(value!) || [];
    const key = fingerprint && AuthService.secretKeys().keys.get(fingerprint);
    const data = Buffer.from(encoded || '', 'base64url');
    if (
      !key ||
      data.length <= NONCE_BYTES + TAG_BYTES ||
      // the spare bits of the last character must not go unnoticed
      data.toString('base64url') !== encoded
    ) {
      throw new SecretUnreadableError(field, fingerprint);
    }

    try {
      const decipher = crypto.createDecipheriv(
        'aes-256-gcm',
        key,
        data.subarray(0, NONCE_BYTES),
        { authTagLength: TAG_BYTES }
      );
      decipher.setAAD(sealedContext(fingerprint, field));
      decipher.setAuthTag(data.subarray(NONCE_BYTES, NONCE_BYTES + TAG_BYTES));
      return Buffer.concat([
        decipher.update(data.subarray(NONCE_BYTES + TAG_BYTES)),
        decipher.final(),
      ]).toString('utf8');
    } catch {
      throw new SecretUnreadableError(field, fingerprint);
    }
  }

  /** A copy for the provider call: the row itself stays as it is stored. */
  static openIntegration<T extends Partial<IntegrationSecrets>>(
    integration: T
  ): Opened<T> {
    if (!integration) {
      return integration as Opened<T>;
    }
    return {
      ...integration,
      ...Object.fromEntries(
        INTEGRATION_SECRET_FIELDS.filter((field) => field in integration).map(
          (field) => [field, AuthService.openSecret(integration[field], field)]
        )
      ),
    } as Opened<T>;
  }
}
