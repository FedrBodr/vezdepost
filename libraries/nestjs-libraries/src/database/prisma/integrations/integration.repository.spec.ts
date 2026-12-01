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

describe('IntegrationRepository refreshed token writes', () => {
  const setup = (count: number) => {
    const updateMany = vi.fn().mockResolvedValue({ count });
    const repository = new IntegrationRepository(
      { model: { integration: { updateMany } } } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never
    );
    return { repository, updateMany };
  };

  it('saves a refreshed pair only over the pair it replaced, never on a deleted channel', async () => {
    const { repository, updateMany } = setup(1);

    await expect(
      repository.saveRefreshedTokens(
        'org-1',
        'int-1',
        'refresh-1',
        'access-2',
        'refresh-2',
        3000
      )
    ).resolves.toBe(true);

    const [{ where, data }] = updateMany.mock.calls[0];
    expect(where).toEqual({
      id: 'int-1',
      organizationId: 'org-1',
      deletedAt: null,
      refreshToken: 'refresh-1',
    });
    expect(data).toMatchObject({
      token: 'access-2',
      refreshToken: 'refresh-2',
      refreshNeeded: false,
      inBetweenSteps: false,
      tokenExpiration: expect.any(Date),
    });
    expect(data).not.toHaveProperty('deletedAt');
  });

  it('reports a write that matched nothing', async () => {
    const { repository } = setup(0);

    await expect(
      repository.saveRefreshedTokens('org-1', 'int-1', 'old', 'a', 'r', 3000)
    ).resolves.toBe(false);
    await expect(
      repository.refreshNeededIfRefreshToken('org-1', 'int-1', 'old')
    ).resolves.toBe(false);
  });

  it('disconnects only while the channel still holds the rejected token', async () => {
    const { repository, updateMany } = setup(1);

    await repository.refreshNeededIfRefreshToken('org-1', 'int-1', 'refresh-1');

    expect(updateMany).toHaveBeenCalledWith({
      where: {
        id: 'int-1',
        organizationId: 'org-1',
        refreshToken: 'refresh-1',
      },
      data: { refreshNeeded: true },
    });
  });
});
