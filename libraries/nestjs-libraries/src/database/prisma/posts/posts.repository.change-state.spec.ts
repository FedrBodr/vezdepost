import { ActivityFailure, RetryState } from '@temporalio/common';
import { DefaultFailureConverter } from '@temporalio/common/lib/converter/failure-converter';
import { defaultPayloadConverter } from '@temporalio/common';
import { describe, expect, it, vi } from 'vitest';
import { BadBody } from '@gitroom/nestjs-libraries/integrations/social.abstract';
import { PostsRepository } from './posts.repository';

const channel = {
  id: 'channel',
  name: 'Channel name',
  providerIdentifier: 'threads',
  internalId: 'internal',
  token: 'row-access-fixture',
  refreshToken: 'row-refresh-fixture',
  customInstanceDetails: 'row-details-fixture',
};

const setup = () => {
  const update = vi.fn().mockResolvedValue({
    id: 'post',
    organizationId: 'org',
    integration: { providerIdentifier: 'threads' },
  });
  const create = vi.fn();
  const repository = new PostsRepository(
    { model: { post: { update } } } as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    { model: { errors: { create } } } as never
  );
  return { repository, update, create };
};

// What the workflow passes to changeState: the failure travels to the workflow
// and back to this activity as JSON
const workflowFailure = (cause: Error) => {
  const converter = new DefaultFailureConverter();
  const failure = converter.errorToFailure(
    new ActivityFailure(
      'Activity task failed',
      'postSocialPending',
      '1',
      RetryState.MAXIMUM_ATTEMPTS_REACHED,
      'worker',
      cause
    ),
    defaultPayloadConverter
  );
  return JSON.parse(
    JSON.stringify(converter.failureToError(failure, defaultPayloadConverter))
  );
};

describe('PostsRepository.changeState', () => {
  it('keeps the channel name in the saved posts, never its credentials', async () => {
    const { repository, create } = setup();

    await repository.changeState('post', 'ERROR', 'Channel disabled', [
      { id: 'post', content: 'Text', integration: channel },
      { id: 'comment', content: 'Reply', token: 'nested-fixture' },
    ]);

    const { body, message } = create.mock.calls[0][0].data;
    expect(message).toBe('Channel disabled');
    expect(JSON.parse(body)).toEqual([
      {
        id: 'post',
        content: 'Text',
        integration: {
          id: 'channel',
          name: 'Channel name',
          providerIdentifier: 'threads',
        },
      },
      { id: 'comment', content: 'Reply', token: '[redacted]' },
    ]);
  });

  it('cleans a serialized activity failure at every depth', async () => {
    const { repository, update, create } = setup();
    // a failure built before the constructor cleaned its own fields
    const cause = new BadBody(
      'threads',
      '{}',
      '{}',
      'Threads refused the post'
    );
    (cause.details as any)[0] = {
      identifier: 'threads',
      json: JSON.stringify({
        error: JSON.stringify({ access_token: 'escaped-fixture' }),
      }),
      body: 'text=Hi&access_token=form-fixture',
      config: { headers: { Authorization: 'Bearer header-fixture' } },
    };
    const error = workflowFailure(cause);
    const details = error.cause.failure.applicationFailureInfo.details;
    expect(details).toBeTruthy();

    await repository.changeState('post', 'ERROR', error, []);

    const saved = update.mock.calls[0][0].data.error;
    expect(create.mock.calls[0][0].data.message).toBe(saved);
    expect(saved).not.toContain('-fixture');
    // the same details, encoded for Temporal
    expect(saved).not.toContain(
      JSON.stringify(details.payloads[0].data).slice(1, 60)
    );
    expect(saved).toContain('Threads refused the post');
    // the calendar shows the same reason as before
    const shown = (text: string) => (repository as any).curatedError(text);
    expect(shown(saved)).toBe('Threads refused the post');
    expect(shown(saved)).toBe(shown(JSON.stringify(error)));
  });
});
