import { describe, expect, it, vi } from 'vitest';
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
    await makeRepo({ integrationUpdate: update, customers }).updateOnCustomerName(
      'org-1',
      'int-1',
      'Acme'
    );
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

describe('IntegrationRepository refuses a credential with the reserved prefix', () => {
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
    };
    return {
      model,
      repository: new IntegrationRepository(
        { model: { integration: model } } as never,
        {} as never,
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
  ])('on connect and refresh: %j', async (values) => {
    const { model, repository } = setup();

    await expect(save(repository, values)).rejects.toMatchObject(refused);
    expect(model.upsert).not.toHaveBeenCalled();
    expect(model.updateMany).not.toHaveBeenCalled();
  });

  it('on page selection', async () => {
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

  it('saves every other value exactly as it came', async () => {
    const { model, repository } = setup();

    await save(repository, { refreshToken: 'refresh', details: 'details' });

    expect(model.upsert.mock.calls[0][0].create).toMatchObject({
      token: 'access',
      refreshToken: 'refresh',
      customInstanceDetails: 'details',
    });
    expect(model.updateMany.mock.calls[0][0].data).toMatchObject({
      token: 'access',
      refreshToken: 'refresh',
    });
  });
});
