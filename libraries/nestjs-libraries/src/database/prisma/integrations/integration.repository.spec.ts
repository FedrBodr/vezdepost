import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthService } from '@gitroom/helpers/auth/auth.service';
import { IntegrationRepository } from './integration.repository';

describe('IntegrationRepository VK Group finalization', () => {
  it('soft-retires the temporary row and transfers its OAuth root to a duplicate legacy row', async () => {
    const existingLegacyIntegration = {
      id: 'existing-signed-group-fixture',
      internalId: '-123',
      rootInternalId: '-123',
      organizationId: 'organization-fixture',
      providerIdentifier: 'vk-group',
      deletedAt: null,
    };
    const findUnique = vi.fn().mockResolvedValue(existingLegacyIntegration);
    const update = vi
      .fn()
      .mockResolvedValueOnce({ id: 'temporary-integration-fixture' })
      .mockResolvedValueOnce({
        ...existingLegacyIntegration,
        rootInternalId: 'vk-group-oauth:42',
      });
    const postsUpdateMany = vi.fn().mockResolvedValue({ count: 0 });
    const integrationPrisma = {
      model: {
        integration: {
          findUnique,
          update,
        },
      },
    };
    const postsPrisma = {
      model: { post: { updateMany: postsUpdateMany } },
    };
    const repository = new IntegrationRepository(
      integrationPrisma as never,
      postsPrisma as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never
    );

    await repository.updateIntegration('temporary-integration-fixture', {
      organizationId: 'organization-fixture',
      internalId: '-123',
      rootInternalId: 'vk-group-oauth:42',
      providerIdentifier: 'vk-group',
      inBetweenSteps: false,
    });

    expect(postsUpdateMany).toHaveBeenCalledExactlyOnceWith({
      where: { integrationId: 'temporary-integration-fixture' },
      data: { deletedAt: expect.any(Date) },
    });
    expect(update).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        where: { id: 'temporary-integration-fixture' },
        data: expect.objectContaining({
          internalId: expect.stringMatching(/^deleted_-123_/),
          deletedAt: expect.any(Date),
        }),
      })
    );
    expect(update).toHaveBeenNthCalledWith(2, {
      where: { id: 'existing-signed-group-fixture' },
      data: {
        organizationId: 'organization-fixture',
        internalId: '-123',
        rootInternalId: 'vk-group-oauth:42',
        providerIdentifier: 'vk-group',
        inBetweenSteps: false,
        disabled: false,
        deletedAt: null,
      },
    });
  });

  it('fails closed before mutating a duplicate row owned by another provider', async () => {
    const findUnique = vi.fn().mockResolvedValue({
      id: 'unrelated-telegram-integration-fixture',
      internalId: '-123',
      organizationId: 'organization-fixture',
      providerIdentifier: 'telegram',
      deletedAt: null,
    });
    const update = vi.fn();
    const postsUpdateMany = vi.fn();
    const repository = new IntegrationRepository(
      {
        model: { integration: { findUnique, update } },
      } as never,
      {
        model: { post: { updateMany: postsUpdateMany } },
      } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never
    );

    await expect(
      repository.updateIntegration('temporary-integration-fixture', {
        organizationId: 'organization-fixture',
        internalId: '-123',
        rootInternalId: 'vk-group-oauth:42',
        providerIdentifier: 'vk-group',
        inBetweenSteps: false,
      })
    ).rejects.toMatchObject({
      code: 'INTEGRATION_PROVIDER_CONFLICT',
    });

    expect(postsUpdateMany).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
  });

  it('resolves an active finalized row by OAuth root, provider, and selected signed id', async () => {
    const findFirst = vi.fn().mockResolvedValue({
      id: 'selected-signed-group-fixture',
    });
    const repository = new IntegrationRepository(
      {
        model: { integration: { findFirst } },
      } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never
    );

    await repository.getIntegrationByRootInternalId(
      'organization-fixture',
      'vk-group-oauth:42',
      'vk-group',
      '-123'
    );

    expect(findFirst).toHaveBeenCalledExactlyOnceWith({
      where: {
        organizationId: 'organization-fixture',
        rootInternalId: 'vk-group-oauth:42',
        providerIdentifier: 'vk-group',
        internalId: '-123',
        deletedAt: null,
      },
    });
  });
});

describe('IntegrationRepository credential-safe writes', () => {
  const makeRepo = (overrides: {
    integrationUpdate: ReturnType<typeof vi.fn>;
    customers?: unknown;
  }) =>
    new IntegrationRepository(
      {
        model: { integration: { update: overrides.integrationUpdate } },
      } as never,
      {} as never,
      {} as never,
      {} as never,
      (overrides.customers ?? {}) as never,
      {} as never,
      {} as never
    );

  it('updateIntegrationGroup selects only the id, never the token', async () => {
    const update = vi.fn().mockResolvedValue({ id: 'int-1' });
    await makeRepo({ integrationUpdate: update }).updateIntegrationGroup(
      'org-1',
      'int-1',
      'group-1'
    );
    expect(update).toHaveBeenCalledWith(
      expect.objectContaining({ select: { id: true } })
    );
  });

  it('updateOnCustomerName selects only the id, never the token', async () => {
    const update = vi.fn().mockResolvedValue({ id: 'int-1' });
    const customers = {
      model: {
        customer: {
          findFirst: vi.fn().mockResolvedValue({ id: 'cust-1' }),
          create: vi.fn(),
        },
      },
    };
    await makeRepo({
      integrationUpdate: update,
      customers,
    }).updateOnCustomerName('org-1', 'int-1', 'Acme');
    expect(update).toHaveBeenCalledWith(
      expect.objectContaining({ select: { id: true } })
    );
  });

  it('updateNameAndUrl selects only the id, never the token', async () => {
    const update = vi.fn().mockResolvedValue({ id: 'int-1' });
    await makeRepo({ integrationUpdate: update }).updateNameAndUrl(
      'int-1',
      'New name',
      'https://cdn.test/pic.jpg'
    );
    expect(update).toHaveBeenCalledWith(
      expect.objectContaining({ select: { id: true } })
    );
  });
});

describe('IntegrationRepository customers', () => {
  const makeRepo = (
    customer: Record<string, ReturnType<typeof vi.fn>>,
    integration: Record<string, ReturnType<typeof vi.fn>> = {},
    transaction: unknown = {}
  ) =>
    new IntegrationRepository(
      { model: { integration } } as never,
      {} as never,
      {} as never,
      {} as never,
      { model: { customer } } as never,
      {} as never,
      { model: transaction } as never
    );

  it('connects a channel only to a live customer of the same organization', async () => {
    const update = vi.fn().mockResolvedValue({ id: 'int-1' });
    await makeRepo({}, { update }).updateIntegrationGroup(
      'org-1',
      'int-1',
      'cust-1'
    );
    expect(update).toHaveBeenCalledWith({
      select: { id: true },
      where: { id: 'int-1', organizationId: 'org-1' },
      data: {
        customer: {
          connect: { id: 'cust-1', orgId: 'org-1', deletedAt: null },
        },
      },
    });
  });

  it('updateOnCustomerName ignores deleted customers and trims the name', async () => {
    const findFirst = vi.fn().mockResolvedValue(null);
    const create = vi.fn().mockResolvedValue({ id: 'cust-new' });
    const update = vi.fn().mockResolvedValue({ id: 'int-1' });
    await makeRepo({ findFirst, create }, { update }).updateOnCustomerName(
      'org-1',
      'int-1',
      '  Acme '
    );
    expect(findFirst).toHaveBeenCalledWith({
      where: { orgId: 'org-1', name: 'Acme', deletedAt: null },
    });
    expect(create).toHaveBeenCalledWith({
      data: { name: 'Acme', orgId: 'org-1' },
    });
    expect(update.mock.calls[0][0].data).toEqual({
      customer: { connect: { id: 'cust-new' } },
    });
  });

  it('updateOnCustomerName removes the channel from its customer on a blank name', async () => {
    const findFirst = vi.fn();
    const create = vi.fn();
    const update = vi.fn().mockResolvedValue({ id: 'int-1' });
    await makeRepo({ findFirst, create }, { update }).updateOnCustomerName(
      'org-1',
      'int-1',
      '   '
    );
    expect(findFirst).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
    expect(update.mock.calls[0][0].data).toEqual({
      customer: { disconnect: true },
    });
  });

  it('lists the live customers sorted by name', async () => {
    const findMany = vi.fn().mockResolvedValue([]);
    await makeRepo({ findMany }).customers('org-1');
    expect(findMany).toHaveBeenCalledWith({
      where: { orgId: 'org-1', deletedAt: null },
      orderBy: { name: 'asc' },
    });
  });

  it('createCustomer returns only the id and the name', async () => {
    const create = vi.fn().mockResolvedValue({ id: 'cust-1', name: 'Acme' });
    await makeRepo({ create }).createCustomer('org-1', 'Acme');
    expect(create).toHaveBeenCalledWith({
      select: { id: true, name: true },
      data: { name: 'Acme', orgId: 'org-1' },
    });
  });

  // only customer and integration exist on the transaction client: touching
  // the posts would throw
  const makeTransaction = (count: number) => {
    const tx = {
      customer: { updateMany: vi.fn().mockResolvedValue({ count }) },
      integration: { updateMany: vi.fn().mockResolvedValue({ count: 2 }) },
    };
    const $transaction = vi.fn((run: (client: typeof tx) => unknown) =>
      run(tx)
    );
    return { tx, $transaction };
  };

  it('deleteCustomer soft deletes it and unlinks every channel in one transaction', async () => {
    const { tx, $transaction } = makeTransaction(1);

    expect(
      await makeRepo({}, {}, { $transaction }).deleteCustomer('org-1', 'cust-1')
    ).toBe(true);

    expect($transaction).toHaveBeenCalledTimes(1);
    expect(tx.customer.updateMany).toHaveBeenCalledWith({
      where: { id: 'cust-1', orgId: 'org-1', deletedAt: null },
      data: { deletedAt: expect.any(Date) },
    });
    expect(tx.integration.updateMany).toHaveBeenCalledWith({
      where: { customerId: 'cust-1' },
      data: { customerId: null },
    });
  });

  it('deleteCustomer leaves the channels alone when the customer is not found', async () => {
    const { tx, $transaction } = makeTransaction(0);

    expect(
      await makeRepo({}, {}, { $transaction }).deleteCustomer('org-1', 'cust-x')
    ).toBe(false);
    expect(tx.integration.updateMany).not.toHaveBeenCalled();
  });
});

describe('IntegrationRepository channel credentials', () => {
  beforeEach(() => {
    vi.stubEnv(
      'INTEGRATION_SECRETS_KEYS',
      Buffer.alloc(32, 1).toString('base64')
    );
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  const refused = {
    status: 400,
    message: 'Invalid credentials',
  };
  const setup = () => {
    const model = {
      upsert: vi.fn().mockResolvedValue({ id: 'int-1' }),
      updateMany: vi.fn(),
      update: vi.fn().mockResolvedValue({ id: 'int-1' }),
      findUnique: vi.fn().mockResolvedValue(null),
      findFirst: vi.fn().mockResolvedValue(null),
      findMany: vi.fn().mockResolvedValue([]),
    };
    return {
      model,
      repository: new IntegrationRepository(
        { model: { integration: model } } as never,
        { model: { post: { updateMany: vi.fn() } } } as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never
      ),
    };
  };
  const save = (
    repository: IntegrationRepository,
    values: { token?: string; refreshToken?: string; details?: string }
  ) =>
    repository.createOrUpdateIntegration(
      undefined,
      true,
      'org-1',
      'Name',
      undefined,
      'social',
      'internal',
      'lemmy',
      values.token ?? 'access',
      values.refreshToken,
      undefined,
      undefined,
      false,
      undefined,
      undefined,
      values.details
    );

  it.each([
    { token: 'enc:v1:zz:AAAA' },
    { refreshToken: 'enc:v1:zz:AAAA' },
    { details: 'enc:v1:zz:AAAA' },
  ])(
    'refuses the reserved prefix on connect and refresh: %j',
    async (values) => {
      const { model, repository } = setup();

      await expect(save(repository, values)).rejects.toMatchObject(refused);
      expect(model.upsert).not.toHaveBeenCalled();
      expect(model.updateMany).not.toHaveBeenCalled();
    }
  );

  it('refuses the reserved prefix on page selection', async () => {
    const { model, repository } = setup();

    await expect(
      repository.updateIntegration('int-1', {
        organizationId: 'org-1',
        internalId: 'page',
        token: 'enc:v1:zz:AAAA',
      })
    ).rejects.toMatchObject(refused);
    expect(model.update).not.toHaveBeenCalled();
  });

  const { token, refreshToken, customInstanceDetails } = {
    token: 'access-fixture',
    refreshToken: 'refresh-fixture',
    customInstanceDetails: 'details-fixture',
  };
  const open = (data: any) => AuthService.openIntegration(data);

  it('seals every write of a connection, the copies for a one-time token too', async () => {
    const { model, repository } = setup();

    await save(repository, {
      token,
      refreshToken,
      details: customInstanceDetails,
    });

    const { create, update } = model.upsert.mock.calls[0][0];
    const copies = model.updateMany.mock.calls[0][0].data;
    expect(JSON.stringify([create, update, copies])).not.toContain('-fixture');
    expect(open(create)).toMatchObject({
      token,
      refreshToken,
      customInstanceDetails,
    });
    expect(open(update)).toMatchObject({
      token,
      refreshToken,
      customInstanceDetails,
    });
    expect(open(copies)).toMatchObject({ token, refreshToken });
  });

  it('keeps an empty refresh token empty and never wipes the stored one', async () => {
    const { model, repository } = setup();

    await save(repository, { token });

    const { create, update } = model.upsert.mock.calls[0][0];
    expect(create.refreshToken).toBe('');
    expect(create).not.toHaveProperty('customInstanceDetails');
    // Prisma skips undefined
    expect(update.refreshToken).toBeUndefined();
    expect(update.customInstanceDetails).toBeUndefined();
  });

  it.each([
    ['the same row', null, 'temporary'],
    ['another row of this page', { id: 'existing' }, 'existing'],
  ])('seals a page selection written to %s', async (_name, existing, id) => {
    const { model, repository } = setup();
    model.findUnique.mockResolvedValue(existing);

    await repository.updateIntegration('temporary', {
      organizationId: 'org-1',
      internalId: 'page',
      name: 'Page',
      token,
      refreshToken,
    });

    const call = model.update.mock.calls.at(-1)![0];
    expect(call.where).toEqual({ id });
    expect(call.data.name).toBe('Page');
    expect(call.data).not.toHaveProperty('customInstanceDetails');
    expect(JSON.stringify(call.data)).not.toContain('-fixture');
    expect(open(call.data)).toMatchObject({ token, refreshToken });
  });

  it('leaves no credentials of a deleted account', async () => {
    const { model, repository } = setup();
    model.findMany.mockResolvedValue([
      {
        id: 'int-1',
        name: 'Name',
        internalId: 'internal',
        rootInternalId: 'root',
        token,
        refreshToken,
        customInstanceDetails,
      },
    ]);

    await repository.deleteIntegrationsForAccount('org-1');

    const { data } = model.update.mock.calls[0][0];
    expect(data).toMatchObject({
      token: '',
      refreshToken: null,
      customInstanceDetails: null,
    });
    // still found when the same channel comes from a new account
    expect(data.rootInternalId).toBe(
      createHash('md5').update('root').digest('hex')
    );
  });
});
