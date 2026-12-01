import 'reflect-metadata';
import { describe, expect, it, vi } from 'vitest';
import { TEMPORAL_ACTIVITY_METHOD } from 'nestjs-temporal-core/dist/constants';
import { IntegrationsActivity } from './integrations.activity';
import { PostActivity } from './post.activity';

const activityNames = (activity: { prototype: object }) =>
  Object.values(
    (Reflect.getMetadata(TEMPORAL_ACTIVITY_METHOD, activity.prototype) ||
      {}) as Record<string, { name: string }>
  ).map(({ name }) => name);

describe('IntegrationsActivity', () => {
  it('registers the scheduled refresh under a name no other activity uses', () => {
    const integrationNames = activityNames(IntegrationsActivity);

    expect(integrationNames).toContain('scheduledRefreshToken');
    expect(
      integrationNames.filter((name) =>
        activityNames(PostActivity).includes(name)
      )
    ).toEqual([]);
  });

  it('refreshes with the scheduled flag, so a transient failure is retried', async () => {
    const refresh = vi.fn().mockResolvedValue(false);
    const activity = new IntegrationsActivity(
      {} as never,
      { refresh } as never
    );
    const integration = { id: 'int-1' } as never;

    await activity.scheduledRefreshToken(integration);

    expect(refresh).toHaveBeenCalledWith(integration, '', { scheduled: true });
  });
});
