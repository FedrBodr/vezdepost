import { describe, expect, it, vi } from 'vitest';
import { IntegrationListTool } from './integration.list.tool';

const channel = (id: string, customer: unknown) => ({
  id,
  name: id,
  picture: 'https://images.example/a.jpg',
  providerIdentifier: 'vk',
  token: 'secret-token',
  refreshToken: 'secret-refresh',
  customer,
});

const list = async (group?: string) => {
  const integrationService = {
    getIntegrationsList: vi
      .fn()
      .mockResolvedValue([
        channel('grouped', { id: 'cust-1', name: 'Acme', orgId: 'org-1' }),
        channel('free', null),
      ]),
  };
  const tool = new IntegrationListTool(integrationService as any).run();
  const result: any = await tool.execute!({ group }, {
    requestContext: new Map([
      ['organization', JSON.stringify({ id: 'org-1' })],
    ]),
  } as any);
  return result.output;
};

describe('IntegrationListTool groups', () => {
  it('filters by a group, by "none", and lists everything without a filter', async () => {
    const ids = (channels: any[]) => channels.map((p) => p.id);
    expect(ids(await list('cust-1'))).toEqual(['grouped']);
    expect(ids(await list('none'))).toEqual(['free']);
    expect(ids(await list())).toEqual(['grouped', 'free']);
  });

  it('returns the group of a channel and no tokens', async () => {
    const channels = await list();
    expect(channels[0].customer).toEqual({ id: 'cust-1', name: 'Acme' });
    expect(channels[1].customer).toBeUndefined();
    expect(JSON.stringify(channels)).not.toContain('secret');
  });
});
