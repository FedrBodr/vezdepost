import { Injectable } from '@nestjs/common';
import {
  AuthService,
  INTEGRATION_SECRET_FIELDS,
  IntegrationSecrets,
  SecretUnreadableError,
} from '@gitroom/helpers/auth/auth.service';
import { redactForStorage } from '@gitroom/nestjs-libraries/integrations/social.abstract';
import {
  PrismaRepository,
  PrismaService,
} from '@gitroom/nestjs-libraries/database/prisma/prisma.service';
import {
  IntegrationSecretsRepository,
  IntegrationSecretsRow,
} from '@gitroom/nestjs-libraries/database/prisma/integrations/integration.secrets.repository';

const ATTEMPTS = 3;

type PlatformReport = {
  channels: number;
  // values, not channels: each channel has up to three of them
  plain: number;
  sealed: Record<string, number>;
  empty: number;
  unreadable: number;
};

async function* pages<T extends { id: string }>(
  load: (after: string) => Promise<T[]>
) {
  let after = '';
  while (true) {
    const rows = await load(after);
    if (!rows.length) {
      return;
    }
    yield* rows;
    after = rows[rows.length - 1].id;
  }
}

// Chat numbers and the like are not secrets, and would be found in any text
const MIN_SECRET_LENGTH = 17;

const withoutSecrets = (value: any, secrets: string[]): any => {
  if (typeof value === 'string') {
    return secrets.reduce(
      (text, secret) => text.split(secret).join('[redacted]'),
      value
    );
  }
  if (!value || typeof value !== 'object') {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => withoutSecrets(item, secrets));
  }
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [
      key,
      withoutSecrets(item, secrets),
    ])
  );
};

// The same text when there is nothing to clean in it
const cleanSaved = (text: string, secrets: string[]) => {
  try {
    let value: unknown = text;
    try {
      value = JSON.parse(text);
    } catch {
      /** not JSON, cleaned as a text **/
    }
    const cleaned = withoutSecrets(redactForStorage(value), secrets);
    if (JSON.stringify(cleaned) === JSON.stringify(value)) {
      return text;
    }
    return value === text ? cleaned : JSON.stringify(cleaned);
  } catch {
    return '[redacted]';
  }
};

type Field = (typeof INTEGRATION_SECRET_FIELDS)[number];

const pick = ({
  token,
  refreshToken,
  customInstanceDetails,
}: IntegrationSecrets) => ({ token, refreshToken, customInstanceDetails });

@Injectable()
export class IntegrationSecretsService {
  constructor(private _repository: IntegrationSecretsRepository) {}

  // A single channel that cannot be read must not stop everybody, so only a
  // key that fits less than half of the channels does.
  async assertReadable() {
    const keys = [...AuthService.secretKeys().keys.keys()];
    const counts = await this._repository.countForeign(keys);
    if (counts.foreignTokens * 2 > counts.tokens) {
      throw new Error(
        `INTEGRATION_SECRETS_KEYS: ${counts.foreignTokens} of ${
          counts.tokens
        } channels need another key, this server has ${keys.join(', ')}`
      );
    }
    return counts;
  }

  /** Counts only, no values. */
  async check() {
    const { active, source } = AuthService.secretKeys();
    const platforms: Record<string, PlatformReport> = {};
    for await (const row of pages((id) =>
      this._repository.integrationsAfter(id)
    )) {
      const report = (platforms[row.providerIdentifier] ||= {
        channels: 0,
        plain: 0,
        sealed: {},
        empty: 0,
        unreadable: 0,
      });
      report.channels++;
      for (const field of INTEGRATION_SECRET_FIELDS) {
        const value = row[field];
        if (!value) {
          report.empty++;
        } else if (!AuthService.isSealed(value)) {
          report.plain++;
        } else if (this.open(row, field) === undefined) {
          report.unreadable++;
        } else {
          const key = value.split(':')[2];
          report.sealed[key] = (report.sealed[key] || 0) + 1;
        }
      }
    }

    const errors = { rows: 0, toClean: 0 };
    for await (const row of pages((id) => this._repository.errorsAfter(id))) {
      errors.rows++;
      const secrets = this.secretsOf(row.post?.integration);
      errors.toClean += +(
        cleanSaved(row.body, secrets) !== row.body ||
        cleanSaved(row.message, secrets) !== row.message
      );
    }
    const posts = { rows: 0, toClean: 0 };
    for await (const row of pages((id) =>
      this._repository.failedPostsAfter(id)
    )) {
      posts.rows++;
      posts.toClean += +(
        cleanSaved(row.error!, this.secretsOf(row.integration)) !== row.error
      );
    }

    return { key: { active, source }, platforms, errors, posts };
  }

  /** Seals every value that is not sealed yet. Safe to repeat. */
  async apply(options: { providers?: string[]; limit?: number } = {}) {
    await this.assertReadable();
    return this.rewrite(
      (value) => !AuthService.isSealed(value),
      (value, field) => AuthService.sealSecret(value, field),
      options
    );
  }

  /** Seals again, with the first key, what another key has sealed. */
  async rekey() {
    await this.assertReadable();
    const current = `enc:v1:${AuthService.secretKeys().active}:`;
    return this.rewrite(
      (value) => AuthService.isSealed(value) && !value.startsWith(current),
      (value, field) => AuthService.sealSecret(value, field)
    );
  }

  /**
   * Saves every sealed value the way it was before sealing. Needed before a
   * return to a version that cannot open them. Safe to repeat.
   */
  unseal() {
    return this.rewrite(
      (value) => AuthService.isSealed(value),
      (value) => value
    );
  }

  /**
   * Cleans the errors saved before PostsRepository.changeState cleaned them.
   * The reason of a failure stays. One pass: an error saved meanwhile is clean.
   */
  async cleanErrors() {
    await this.assertReadable();
    const errors = { changed: 0, busy: 0 };
    for await (const row of pages((id) => this._repository.errorsAfter(id))) {
      const secrets = this.secretsOf(row.post?.integration);
      const message = cleanSaved(row.message, secrets);
      const body = cleanSaved(row.body, secrets);
      if (message !== row.message || body !== row.body) {
        (await this._repository.replaceSavedError(row, { message, body }))
          ? errors.changed++
          : errors.busy++;
      }
    }

    const posts = { changed: 0, busy: 0 };
    for await (const row of pages((id) =>
      this._repository.failedPostsAfter(id)
    )) {
      const error = cleanSaved(row.error!, this.secretsOf(row.integration));
      if (error !== row.error) {
        (await this._repository.replacePostError(row, error))
          ? posts.changed++
          : posts.busy++;
      }
    }
    return { errors, posts };
  }

  // Row by row, only over the values that were read, so it can be interrupted
  // and repeated at any point. A row that changed in between is read again.
  private async rewrite(
    applies: (value: string) => boolean,
    save: (opened: string, field: Field) => string | null | undefined,
    {
      providers,
      limit = Infinity,
    }: { providers?: string[]; limit?: number } = {}
  ) {
    let changed = 0;
    let busy = 0;
    let unreadable: string[] = [];
    for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
      busy = 0;
      unreadable = [];
      for await (const row of pages((id) =>
        this._repository.integrationsAfter(id, providers)
      )) {
        if (changed >= limit) {
          break;
        }
        // A row with one unreadable value is left as it is
        const opened = INTEGRATION_SECRET_FIELDS.map((field) =>
          this.open(row, field)
        );
        if (opened.includes(undefined)) {
          unreadable.push(row.id);
          continue;
        }
        const data: IntegrationSecrets = pick(row);
        INTEGRATION_SECRET_FIELDS.forEach((field, index) => {
          if (row[field] && applies(row[field]!)) {
            data[field] = save(opened[index]!, field)!;
          }
        });
        if (INTEGRATION_SECRET_FIELDS.every((f) => data[f] === row[f])) {
          continue;
        }
        // Nothing is written that does not open to the same value
        if (
          INTEGRATION_SECRET_FIELDS.some(
            (field, index) =>
              AuthService.openSecret(data[field], field) !== opened[index]
          )
        ) {
          unreadable.push(row.id);
          continue;
        }
        (await this._repository.replaceSecrets(row, data)) ? changed++ : busy++;
      }
      if (!busy) {
        break;
      }
    }
    return { changed, busy, unreadable };
  }

  private secretsOf(row?: IntegrationSecretsRow | null) {
    return !row
      ? []
      : INTEGRATION_SECRET_FIELDS.flatMap((field) => [
          ...(this.open(row, field) || '').split('&&&&'),
          row[field] || '',
        ]).filter((value) => value.length >= MIN_SECRET_LENGTH);
  }

  // undefined when the value cannot be read, null stays null
  private open(row: IntegrationSecretsRow, field: Field) {
    try {
      return AuthService.openSecret(row[field], field);
    } catch (err) {
      if (err instanceof SecretUnreadableError) {
        return undefined;
      }
      throw err;
    }
  }
}

/**
 * Runs before the application is created, so that no work is taken with a wrong
 * key: every publication and token refresh would fail.
 */
export const checkIntegrationSecrets = async () => {
  const { active, source } = AuthService.secretKeys();
  const prisma = new PrismaService();
  try {
    const { foreignChannels } = await new IntegrationSecretsService(
      new IntegrationSecretsRepository(
        new PrismaRepository(prisma),
        new PrismaRepository(prisma),
        new PrismaRepository(prisma)
      )
    ).assertReadable();
    console.log(`Channel credentials key ${active} from ${source}`);
    if (source === 'JWT_SECRET') {
      console.warn(
        'INTEGRATION_SECRETS_KEYS is not set: the key for channel credentials is derived from JWT_SECRET'
      );
    }
    if (foreignChannels) {
      console.error(
        `Channels that need a key this server does not have: ${foreignChannels}`
      );
    }
  } finally {
    await prisma.$disconnect();
  }
};
