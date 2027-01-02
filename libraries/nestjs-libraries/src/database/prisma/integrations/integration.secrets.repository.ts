import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaRepository } from '@gitroom/nestjs-libraries/database/prisma/prisma.service';
import {
  INTEGRATION_SECRET_FIELDS,
  IntegrationSecrets,
} from '@gitroom/helpers/auth/auth.service';

const PAGE = 100;

const integrationSelect = {
  id: true,
  providerIdentifier: true,
  token: true,
  refreshToken: true,
  customInstanceDetails: true,
  updatedAt: true,
} satisfies Prisma.IntegrationSelect;

export type IntegrationSecretsRow = Prisma.IntegrationGetPayload<{
  select: typeof integrationSelect;
}>;

@Injectable()
export class IntegrationSecretsRepository {
  constructor(
    private _integration: PrismaRepository<'integration'>,
    private _post: PrismaRepository<'post'>,
    private _errors: PrismaRepository<'errors'>
  ) {}

  // Connected channels with a token, and those whose key is not among `keys`
  async countForeign(keys: string[]) {
    const foreign = (field: keyof IntegrationSecrets) => ({
      [field]: { startsWith: 'enc:' },
      NOT: keys.map((key) => ({ [field]: { startsWith: `enc:v1:${key}:` } })),
    });
    const [tokens, foreignTokens, foreignChannels] = await Promise.all([
      this._integration.model.integration.count({
        where: { deletedAt: null, token: { not: '' } },
      }),
      this._integration.model.integration.count({
        where: { deletedAt: null, ...foreign('token') },
      }),
      this._integration.model.integration.count({
        where: { OR: INTEGRATION_SECRET_FIELDS.map(foreign) },
      }),
    ]);
    return { tokens, foreignTokens, foreignChannels };
  }

  // Deleted channels are included
  integrationsAfter(id: string) {
    return this._integration.model.integration.findMany({
      where: { id: { gt: id } },
      orderBy: { id: 'asc' },
      take: PAGE,
      select: integrationSelect,
    });
  }

  // Writes only over the values that were read: a token refreshed in between
  // stays. updatedAt is kept, the alerts tell a broken channel by it.
  async replaceSecrets(row: IntegrationSecretsRow, data: IntegrationSecrets) {
    const { count } = await this._integration.model.integration.updateMany({
      where: {
        id: row.id,
        token: row.token,
        refreshToken: row.refreshToken,
        customInstanceDetails: row.customInstanceDetails,
        updatedAt: row.updatedAt,
      },
      data: { ...data, updatedAt: row.updatedAt },
    });
    return count > 0;
  }

  errorsAfter(id: string) {
    return this._errors.model.errors.findMany({
      where: { id: { gt: id } },
      orderBy: { id: 'asc' },
      take: PAGE,
      select: { id: true, message: true, body: true },
    });
  }

  failedPostsAfter(id: string) {
    return this._post.model.post.findMany({
      where: { id: { gt: id }, error: { not: null } },
      orderBy: { id: 'asc' },
      take: PAGE,
      select: { id: true, error: true },
    });
  }
}
