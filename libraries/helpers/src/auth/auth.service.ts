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
}
