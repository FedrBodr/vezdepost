import { afterEach, describe, expect, it, vi } from 'vitest';
import { PostActivity } from './post.activity';

const integration = {
  id: 'integration-1',
  organizationId: 'org-1',
  providerIdentifier: 'some-network',
  name: 'My channel',
  token: 'token-fixture',
} as any;

const createActivity = (result: unknown) => {
  const notifications = { inAppNotification: vi.fn().mockResolvedValue(undefined) };
  const activity = new PostActivity(
    {} as any,
    notifications as any,
    {
      getSocialIntegration: () => ({
        finalizePost: vi.fn().mockResolvedValue(result),
      }),
    } as any,
    {} as any,
    {} as any,
    {} as any,
    {} as any,
    {} as any,
    {} as any
  );
  return { activity, notifications };
};

const completed = {
  status: 'completed',
  postId: 'video-1',
  releaseURL: 'https://network.test/video-1',
};

describe('PostActivity.finalizePost notice', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('tells the organization what is left to do by hand', async () => {
    const { activity, notifications } = createActivity({
      ...completed,
      notice: 'Published without the cover',
    });

    await expect(activity.finalizePost(integration, {})).resolves.toMatchObject(
      completed
    );
    expect(notifications.inAppNotification).toHaveBeenCalledExactlyOnceWith(
      'org-1',
      'Your post on Some-network for My channel needs attention',
      'Published without the cover',
      true,
      false,
      'info'
    );
  });

  it.each([
    ['a finished post', completed],
    ['a pending post', { status: 'pending', pendingData: {} }],
  ])('says nothing about %s without a notice', async (_name, result) => {
    const { activity, notifications } = createActivity(result);

    await expect(activity.finalizePost(integration, {})).resolves.toEqual(
      result
    );
    expect(notifications.inAppNotification).not.toHaveBeenCalled();
  });

  it('does not wait for a notification that hangs', async () => {
    vi.useFakeTimers();
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const { activity, notifications } = createActivity({
      ...completed,
      notice: 'Published without the cover',
    });
    notifications.inAppNotification.mockReturnValue(new Promise(() => undefined));

    try {
      const finished = vi.fn();
      activity.finalizePost(integration, {}).then(finished);
      await vi.advanceTimersByTimeAsync(31_000);

      expect(finished).toHaveBeenCalledWith(expect.objectContaining(completed));
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps the post published when the notification fails', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const { activity, notifications } = createActivity({
      ...completed,
      notice: 'Published without the cover',
    });
    notifications.inAppNotification.mockRejectedValue(new Error('no database'));

    await expect(activity.finalizePost(integration, {})).resolves.toMatchObject(
      completed
    );
  });
});
