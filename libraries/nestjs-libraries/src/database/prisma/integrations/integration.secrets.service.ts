import { Injectable } from '@nestjs/common';
import {
  AuthService,
  INTEGRATION_SECRET_FIELDS,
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

// Whether the text would be saved differently now (PostsRepository.changeState)
const hasCredentials = (text: string) => {
  let value: unknown = text;
  try {
    value = JSON.parse(text);
  } catch {
    /** not JSON, cleaned as a text **/
  }
  return JSON.stringify(redactForStorage(value)) !== JSON.stringify(value);
};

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
      errors.toClean += +(
        hasCredentials(row.body) || hasCredentials(row.message)
      );
    }
    const posts = { rows: 0, toClean: 0 };
    for await (const row of pages((id) =>
      this._repository.failedPostsAfter(id)
    )) {
      posts.rows++;
      posts.toClean += +hasCredentials(row.error!);
    }

    return { key: { active, source }, platforms, errors, posts };
  }

  /**
   * Saves every sealed value the way it was before sealing. Needed before a
   * return to a version that cannot open them. Safe to repeat.
   */
  async unseal() {
    let changed = 0;
    let busy = 0;
    let unreadable: string[] = [];
    for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
      busy = 0;
      unreadable = [];
      for await (const row of pages((id) =>
        this._repository.integrationsAfter(id)
      )) {
        if (
          !INTEGRATION_SECRET_FIELDS.some((field) =>
            AuthService.isSealed(row[field])
          )
        ) {
          continue;
        }
        const opened = INTEGRATION_SECRET_FIELDS.map((field) =>
          this.open(row, field)
        );
        if (opened.includes(undefined)) {
          unreadable.push(row.id);
          continue;
        }
        const [token, refreshToken, customInstanceDetails] = opened;
        if (
          await this._repository.replaceSecrets(row, {
            token: token!,
            refreshToken: refreshToken!,
            customInstanceDetails: customInstanceDetails!,
          })
        ) {
          changed++;
        } else {
          busy++;
        }
      }
      if (!busy) {
        break;
      }
    }
    return { changed, busy, unreadable };
  }

  // undefined when the value cannot be read, null stays null
  private open(
    row: IntegrationSecretsRow,
    field: (typeof INTEGRATION_SECRET_FIELDS)[number]
  ) {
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
