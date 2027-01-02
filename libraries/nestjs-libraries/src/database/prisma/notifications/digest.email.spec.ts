import { describe, expect, it, vi } from 'vitest';
import { NotificationService } from './notification.service';

const success = { title: 'Post published', message: 'One', type: 'success' } as const;
const fail = { title: 'Post failed', message: 'Two', type: 'fail' } as const;
const info = { title: 'Reconnect', message: 'Three', type: 'info' } as const;

const member = (id: string, settings = {}, disabled = false) => ({
  role: 'USER',
  disabled,
  user: {
    id,
    email: `${id}@example.test`,
    sendSuccessEmails: true,
    sendFailureEmails: true,
    sendStreakEmails: true,
    ...settings,
  },
});

const create = (users: ReturnType<typeof member>[] | null) => {
  const sendEmail = vi.fn().mockResolvedValue(undefined);
  const signalWithStart = vi.fn().mockResolvedValue(undefined);
  const service = new NotificationService(
    { createNotification: vi.fn() } as any,
    { sendEmail } as any,
    { getTeam: vi.fn().mockResolvedValue(users && { users }) } as any,
    { client: { getRawClient: () => ({ workflow: { signalWithStart } }) } } as any
  );
  return { service, sendEmail, signalWithStart };
};

const send = async (
  users: ReturnType<typeof member>[] | null,
  items: Array<typeof success | typeof fail | typeof info>
) => {
  const { service, sendEmail } = create(users);
  await service.sendDigestEmail({
    organizationId: 'org-1',
    userId: 'user-1',
    items,
  });
  return sendEmail.mock.calls;
};

describe('the digest email', () => {
  it('has the title of its only notification', async () => {
    expect(await send([member('user-1')], [fail])).toEqual([
      ['user-1@example.test', 'Post failed', 'Two', 'bottom'],
    ]);
  });

  it('has our name when there are several notifications', async () => {
    expect(await send([member('user-1')], [success, fail])).toEqual([
      [
        'user-1@example.test',
        '[Vezdepost] Your latest notifications',
        'One<br/>Two',
        'bottom',
      ],
    ]);
  });

  it('goes only to the member it was asked for', async () => {
    const calls = await send([member('user-2'), member('user-1')], [info]);
    expect(calls.map(([to]) => to)).toEqual(['user-1@example.test']);
  });

  it('follows the email settings of the member', async () => {
    const quiet = { sendSuccessEmails: false, sendFailureEmails: false };
    expect(
      await send([member('user-1', quiet)], [success, fail, info])
    ).toEqual([['user-1@example.test', 'Reconnect', 'Three', 'bottom']]);
    expect(await send([member('user-1', quiet)], [success, fail])).toEqual([]);
  });

  it('does not go to a member who is disabled in the team', async () => {
    expect(await send([member('user-1', {}, true)], [info])).toEqual([]);
  });

  it('does not go to someone who has left', async () => {
    expect(await send([member('user-2')], [info])).toEqual([]);
    expect(await send(null, [info])).toEqual([]);
  });
});

describe('a notification for the digest', () => {
  it('goes to our workflow under an id upstream does not use', async () => {
    const { service, signalWithStart } = create([]);
    await service.inAppNotification('org-1', 'Title', 'Text', true, true, 'fail');
    expect(signalWithStart).toHaveBeenCalledTimes(1);
    const [name, options] = signalWithStart.mock.calls[0];
    expect(name).toBe('digestEmailWorkflowVezdepostV1');
    expect(options).toMatchObject({
      workflowId: 'digest_email_workflow_vezdepost_v1_org-1',
      signal: 'email',
      signalArgs: [[{ title: 'Title', message: 'Text', type: 'fail' }]],
      args: [{ organizationId: 'org-1' }],
      workflowIdConflictPolicy: 'USE_EXISTING',
    });
  });
});
