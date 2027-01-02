import { Injectable } from '@nestjs/common';
import {
  Activity,
  ActivityMethod,
  TemporalService,
} from 'nestjs-temporal-core';
import { PostsService } from '@gitroom/nestjs-libraries/database/prisma/posts/posts.service';
import {
  NotificationService,
  NotificationType,
} from '@gitroom/nestjs-libraries/database/prisma/notifications/notification.service';
import { Integration, Post, State } from '@prisma/client';
import { isBillingEnabled } from '@gitroom/helpers/utils/is.billing.enabled';
import { analyzePlatformContentV2 } from '@gitroom/helpers/utils/platform.content.analysis';
import { IntegrationManager } from '@gitroom/nestjs-libraries/integrations/integration.manager';
import {
  AuthTokenDetails,
  MediaContent,
  PostDetails,
  SocialProvider,
} from '@gitroom/nestjs-libraries/integrations/social/social.integrations.interface';
import { authorizeMediaSource } from '@gitroom/helpers/utils/media.source';
import {
  isObjectStorageUnavailable,
  ObjectStorageUnavailableError,
} from '@gitroom/helpers/utils/object.storage';
import {
  collectPublicationMediaSourcePaths,
  collectPublicationThreadMediaSourcePaths,
  parsePublicationMediaSources,
} from './publication.media.sources';
import { RefreshIntegrationService } from '@gitroom/nestjs-libraries/integrations/refresh.integration.service';
import { timer } from '@gitroom/helpers/utils/timer';
import { IntegrationService } from '@gitroom/nestjs-libraries/database/prisma/integrations/integration.service';
import { WebhooksService } from '@gitroom/nestjs-libraries/database/prisma/webhooks/webhooks.service';
import { getSsrfSafeDispatcher } from '@gitroom/nestjs-libraries/dtos/webhooks/ssrf.safe.dispatcher';
import { TypedSearchAttributes } from '@temporalio/common';
import {
  organizationId,
  postId as postIdSearchParam,
} from '@gitroom/nestjs-libraries/temporal/temporal.search.attribute';
import { SubscriptionService } from '@gitroom/nestjs-libraries/database/prisma/subscriptions/subscription.service';
import { PersonalStreakReminderStarter } from '@gitroom/nestjs-libraries/temporal/personal-streak-reminder.starter';
import { ApplicationFailure } from '@temporalio/activity';
import { capitalize } from 'lodash';
import {
  isDeterministicPublicationMediaError,
  PUBLICATION_MEDIA_PREFLIGHT_FAILURE_TYPE,
} from './publication.media.preflight';
import {
  setHeartbeatDetails,
  withHeartbeat,
} from '@gitroom/nestjs-libraries/temporal/temporal.heartbeat';
import {
  BadBody,
  Disconnect,
} from '@gitroom/nestjs-libraries/integrations/social.abstract';

// How long a post waits for the storage of its files before the platform is
// called; a file can also come back to the disk in the meantime.
const STORAGE_WAIT_MS = 5 * 60 * 1000;
const STORAGE_RETRY_MS = 10_000;

// Drops fields the workflow and downstream activities never read — biggest wins are `error` (grows per retry) and `childrenPost` (Prisma side-loads it on every recursive row).
function slimPost(post: any) {
  if (!post) return post;
  const {
    error,
    childrenPost,
    tags,
    description,
    title,
    submittedForOrderId,
    submittedForOrganizationId,
    submittedForOrder,
    submittedForOrganization,
    lastMessageId,
    parentPostId,
    approvedSubmitForOrder,
    deletedAt,
    createdAt,
    updatedAt,
    payoutProblems,
    comments,
    errors,
    ...rest
  } = post;
  return rest;
}

// A genuinely missed occurrence (dead workflow) is only recovered by the
// missing-posts sweep, which runs every hour - so anything later than the
// sweep period plus retry margin is a stale anchor, not a missed publish.
const REANCHOR_GRACE_MS = 2 * 60 * 60 * 1000;

// Starting the email workflow has no deadline of its own, and a hung activity
// would be reported as an unconfirmed post.
const NOTICE_TIMEOUT_MS = 30_000;

// A repeat post keeps its original anchor publishDate forever (updatePost only
// flips the state, the calendar expands occurrences virtually). If the workflow
// gets that raw past date, any (re)start - an accidental edit resetting the
// state to QUEUE, or a missing-posts sweep poke - sleeps 0 and publishes
// instantly, machine-gunning the channel. Roll the returned date forward to the
// next occurrence on the anchor grid instead, so fresh starts wait for the next
// real occurrence. Only for the initial QUEUE run: repeat chain children
// (postNow) run against a PUBLISHED post and must keep publishing immediately.
// Occurrences missed within the grace window still catch up and post.
function reanchorInterval(post: any) {
  if (!post?.intervalInDays || post.state !== State.QUEUE) {
    return post;
  }

  const interval = post.intervalInDays * 24 * 60 * 60 * 1000;
  const late = Date.now() - new Date(post.publishDate).getTime();
  if (late <= REANCHOR_GRACE_MS) {
    return post;
  }

  const next =
    new Date(post.publishDate).getTime() +
    Math.ceil(late / interval) * interval;

  return { ...post, publishDate: new Date(next) };
}

@Injectable()
@Activity()
export class PostActivity {
  constructor(
    private _postService: PostsService,
    private _notificationService: NotificationService,
    private _integrationManager: IntegrationManager,
    private _integrationService: IntegrationService,
    private _refreshIntegrationService: RefreshIntegrationService,
    private _webhookService: WebhooksService,
    private _temporalService: TemporalService,
    private _subscriptionService: SubscriptionService,
    private _personalStreakReminderStarter: PersonalStreakReminderStarter
  ) {}

  @ActivityMethod()
  async getIntegrationById(orgId: string, id: string) {
    return this._integrationService.getIntegrationById(orgId, id);
  }

  @ActivityMethod()
  async searchForMissingThreeHoursPosts() {
    const list = await this._postService.searchForMissingThreeHoursPosts();
    for (const post of list) {
      await this._temporalService.client
        .getRawClient()
        .workflow.signalWithStart('postWorkflowV112', {
          workflowId: `post_${post.id}`,
          taskQueue: 'main',
          signal: 'poke',
          workflowIdConflictPolicy: 'USE_EXISTING',
          signalArgs: [],
          args: [
            {
              taskQueue: post.integration.providerIdentifier
                .split('-')[0]
                .toLowerCase(),
              postId: post.id,
              organizationId: post.organizationId,
            },
          ],
          typedSearchAttributes: new TypedSearchAttributes([
            {
              key: postIdSearchParam,
              value: post.id,
            },
            {
              key: organizationId,
              value: post.organizationId,
            },
          ]),
        });
    }
  }

  @ActivityMethod()
  async updatePost(id: string, postId: string, releaseURL: string) {
    return this._postService.updatePost(id, postId, releaseURL);
  }

  @ActivityMethod()
  async startPersonalStreakReminders(organizationId: string) {
    return this._personalStreakReminderStarter.startForOrganization(
      organizationId
    );
  }

  @ActivityMethod()
  async getPost(orgId: string, postId: string) {
    if (isBillingEnabled()) {
      const subscription = await this._subscriptionService.getSubscription(
        orgId
      );
      if (!subscription) {
        return false;
      }
    }
    const post = await this._postService.getPostById(postId, orgId);
    if (post.deletedAt) {
      return false;
    }

    return reanchorInterval(post);
  }

  @ActivityMethod()
  async getPostsList(orgId: string, postId: string) {
    if (isBillingEnabled()) {
      const subscription = await this._subscriptionService.getSubscription(
        orgId
      );
      if (!subscription) {
        return [];
      }
    }

    const getPosts = await this._postService.getPostsRecursively(
      postId,
      true,
      orgId
    );
    if (!getPosts || getPosts.length === 0 || getPosts[0].parentPostId) {
      return [];
    }

    try {
      // only the root drives the pre-publish sleep and the repeat schedule,
      // the rest are comments
      const [root, ...comments] = getPosts.map(slimPost);
      const posts = [reanchorInterval(root), ...comments];
      const providerIdentifier = posts[0]?.integration?.providerIdentifier;
      if (typeof providerIdentifier !== 'string' || !providerIdentifier) {
        throw new Error('Invalid publication integration');
      }
      // A storage that does not answer says nothing about the file, and an
      // error here would end the workflow. The files are checked once more right
      // before they are sent.
      return await this.resolveAndAuthorizePublicationThreadMedia(
        providerIdentifier,
        posts,
        (path) =>
          authorizeMediaSource(path).catch((error) => {
            if (!(error instanceof ObjectStorageUnavailableError)) throw error;
          })
      );
    } catch (error) {
      if (!isDeterministicPublicationMediaError(error)) throw error;
      throw ApplicationFailure.fromError(error, {
        type: PUBLICATION_MEDIA_PREFLIGHT_FAILURE_TYPE,
        nonRetryable: true,
      });
    }
  }

  @ActivityMethod()
  async isCommentable(integration: Integration) {
    const getIntegration = this._integrationManager.getSocialIntegration(
      integration.providerIdentifier
    );

    return !!getIntegration.comment;
  }

  @ActivityMethod()
  async postComment(
    postId: string,
    lastPostId: string | undefined,
    integration: Integration,
    posts: Post[]
  ) {
    // kept only for in-flight postWorkflowV108 runs, which set a
    // heartbeatTimeout on this activity - removing the sender would kill
    // them. Under V109+ (no heartbeatTimeout) this is a no-op and can be
    // dropped once all V108 executions have drained
    return withHeartbeat(() =>
      this.handleDisconnect(integration, async () => {
        const getIntegration = this._integrationManager.getSocialIntegration(
          integration.providerIdentifier
        );

        const mappedPosts = await this.preparePostDetails(
          integration,
          posts,
          getIntegration
        );
        return this.publishOnce(integration, () =>
          getIntegration.comment(
            integration.internalId,
            postId,
            lastPostId,
            integration.token,
            mappedPosts,
            integration
          )
        );
      })
    );
  }

  @ActivityMethod()
  async postSocial(integration: Integration, posts: Post[]) {
    return this.postSocialInternal(integration, posts, false);
  }

  // Used by postWorkflowV106 and up: providers that implement `postPending`
  // return a `pending` response the workflow resolves via checkPostStatus /
  // finalizePost. Older workflow versions keep calling `postSocial` and get
  // the old blocking behavior.
  @ActivityMethod()
  async postSocialPending(integration: Integration, posts: Post[]) {
    return this.postSocialInternal(integration, posts, true);
  }

  // A Disconnect error means the platform will keep rejecting this channel no
  // matter how many token refreshes (e.g. TikTok's daily active user cap):
  // mark the channel as needing a re-connect and notify the user, then rethrow
  // as BadBody so every workflow version - frozen once on main - treats it as
  // a terminal error without needing a new workflow.
  private async handleDisconnect<T>(
    integration: Integration,
    func: () => Promise<T>
  ): Promise<T> {
    try {
      return await func();
    } catch (err) {
      if (err instanceof Disconnect) {
        try {
          await this._integrationService.disconnectChannel(
            integration.organizationId,
            integration,
            err.message
          );
        } catch (e) {
          /**empty**/
        }

        throw new BadBody(
          integration.providerIdentifier,
          JSON.stringify({}),
          Buffer.from('{}'),
          err.message
        );
      }

      throw err;
    }
  }

  private async postSocialInternal(
    integration: Integration,
    posts: Post[],
    allowPending: boolean
  ) {
    // kept only for in-flight postWorkflowV108 runs, which set a
    // heartbeatTimeout on this activity - removing the sender would kill
    // them. Under V109+ (no heartbeatTimeout) this is a no-op and can be
    // dropped once all V108 executions have drained
    return withHeartbeat(() =>
      this.handleDisconnect(integration, () =>
        this.postSocialBody(integration, posts, allowPending)
      )
    );
  }

  private async postSocialBody(
    integration: Integration,
    posts: Post[],
    allowPending: boolean
  ) {
    // Stage markers: whatever ran last is what a timed-out activity reports.
    // Providers that go through this.fetch overwrite these with the exact URL;
    // the ones on their own HTTP client (x, youtube, bluesky) are still
    // narrowed down to the step they hung on.
    setHeartbeatDetails('subscription lookup');
    if (isBillingEnabled()) {
      const subscription = await this._subscriptionService.getSubscription(
        integration.organizationId
      );

      if (!subscription) {
        throw new Error('No active subscription found for this organization.');
      }
    }

    const getIntegration = this._integrationManager.getSocialIntegration(
      integration.providerIdentifier
    );

    // preparePostDetails updates tags, authorizes the media and serializes the
    // content through capabilities v2
    setHeartbeatDetails('resolve media');
    const mappedPosts = await this.preparePostDetails(
      integration,
      posts,
      getIntegration
    );

    setHeartbeatDetails(`${integration.providerIdentifier}: publish`);
    const postNow = await this.publishOnce(integration, () =>
      allowPending && getIntegration.postPending
        ? getIntegration.postPending(
            integration.internalId,
            integration.token,
            mappedPosts,
            integration
          )
        : getIntegration.post(
            integration.internalId,
            integration.token,
            mappedPosts,
            integration
          )
    );

    // Streak reminders are per user (PersonalStreakReminderStarter), so the
    // organization-wide streakWorkflowV2 is intentionally not started here.
    return postNow;
  }

  // The workflow repeats a publish that failed for an unknown reason. Once the
  // platform was called a part of the post may be out, so a file that could not
  // be read from the storage ends the post instead.
  private async publishOnce<T>(
    integration: Integration,
    publish: () => Promise<T>
  ): Promise<T> {
    try {
      return await publish();
    } catch (error) {
      if (!isObjectStorageUnavailable(error)) throw error;
      throw new BadBody(
        integration.providerIdentifier,
        JSON.stringify({ error: 'The file storage is unavailable' }),
        Buffer.from('{}'),
        'We could not read a file while the post was being published, so it may be out only in part. Please check the channel before you post it again'
      );
    }
  }

  // Repeats what only reads the files while their storage does not answer. Runs
  // before the platform is called, so a repeat never publishes anything twice.
  private async waitForStorage<T>(
    providerIdentifier: string,
    deadline: number,
    read: () => Promise<T>
  ): Promise<T> {
    for (;;) {
      try {
        return await read();
      } catch (error) {
        if (!(error instanceof ObjectStorageUnavailableError)) throw error;
        if (Date.now() + STORAGE_RETRY_MS > deadline) {
          throw new BadBody(
            providerIdentifier,
            JSON.stringify({ error: error.message }),
            Buffer.from('{}'),
            'We could not read the media for this post, so it was not published'
          );
        }
      }
      await timer(STORAGE_RETRY_MS);
    }
  }

  private async preparePostDetails(
    integration: Integration,
    posts: Post[],
    provider: SocialProvider
  ): Promise<PostDetails[]> {
    const deadline = Date.now() + STORAGE_WAIT_MS;
    const withStorage = <T>(read: () => Promise<T>) =>
      this.waitForStorage(integration.providerIdentifier, deadline, read);

    const preflightedPosts = await withStorage(() =>
      this.resolveAndAuthorizePublicationThreadMedia(
        integration.providerIdentifier,
        posts
      )
    );

    const newPosts = await this._postService.updateTags(
      integration.organizationId,
      preflightedPosts as Post[]
    );

    return Promise.all(
      (newPosts || []).map(async (post) => {
        const settings = JSON.parse(post.settings || '{}');
        const normalizedMedia = (await this._postService.updateMedia(
          post.id,
          JSON.parse(post.image || '[]'),
          false
        )) as MediaContent[];
        const analyze = async (media: MediaContent[]) => {
          const capabilities =
            await this._integrationManager.resolveCapabilitiesV2({
              providerName: integration.providerIdentifier,
              settings,
              media: media.map(({ type }) => ({ type })),
              integration,
            });
          const analysis = analyzePlatformContentV2({
            canonicalHtml: post.content,
            settings,
            media,
            capability: capabilities,
            convertMentionFunction: provider.mentionFormat,
          });
          const blocking = analysis.diagnostics.find(
            ({ severity }) => severity === 'error'
          );
          // The content won't change between attempts: a bad_body failure
          // shows the reason (e.g. the MAX limit) instead of being retried
          if (blocking) {
            throw new BadBody(
              integration.providerIdentifier,
              JSON.stringify({}),
              Buffer.from('{}'),
              blocking.message
            );
          }
          return analysis;
        };

        const sourcePaths = collectPublicationMediaSourcePaths({
          providerIdentifier: integration.providerIdentifier,
          settings,
          media: normalizedMedia,
        });
        await withStorage(() =>
          Promise.all(sourcePaths.map((path) => authorizeMediaSource(path)))
        );

        const analysis = await analyze(normalizedMedia);
        const media = provider.convertToJPEG
          ? ((await withStorage(() =>
              this._postService.updateMedia(post.id, normalizedMedia, true)
            )) as MediaContent[])
          : normalizedMedia;

        const fields = analysis.fields;
        return {
          id: post.id,
          fields,
          message:
            fields.body?.value ??
            fields.caption?.value ??
            fields.description?.value ??
            '',
          settings,
          media,
        };
      })
    );
  }

  private async resolveAndAuthorizePublicationThreadMedia<
    T extends { settings?: string | null; image?: string | null }
  >(
    providerIdentifier: string,
    posts: readonly T[],
    authorize: (path: string) => Promise<void> = (path) =>
      authorizeMediaSource(path)
  ): Promise<T[]> {
    const resolvedPosts = await Promise.all(
      posts.map(async (post) => {
        const media = parsePublicationMediaSources(post.image);
        const resolvedMedia = media.some(
          ({ path }) => typeof path !== 'string' || !path.trim()
        )
          ? await this._postService.resolveMediaSources(media)
          : media;
        return { ...post, image: JSON.stringify(resolvedMedia) };
      })
    );
    const sourcePaths = collectPublicationThreadMediaSourcePaths({
      providerIdentifier,
      posts: resolvedPosts,
    });
    await Promise.all(sourcePaths.map((path) => authorize(path)));
    return resolvedPosts;
  }

  @ActivityMethod()
  async checkPostStatus(integration: Integration, pendingData: any) {
    const getIntegration = this._integrationManager.getSocialIntegration(
      integration.providerIdentifier
    );

    return this.handleDisconnect(integration, () =>
      getIntegration.checkPostStatus(integration.token, pendingData, integration)
    );
  }

  @ActivityMethod()
  async finalizePost(integration: Integration, pendingData: any) {
    const getIntegration = this._integrationManager.getSocialIntegration(
      integration.providerIdentifier
    );

    return withHeartbeat(async () => {
      const result = await this.handleDisconnect(integration, () =>
        getIntegration.finalizePost(integration.token, pendingData, integration)
      );

      // The post is already published, so a failed notification must not fail
      // the activity.
      if (result.status === 'completed' && result.notice) {
        try {
          const sent = await Promise.race([
            this._notificationService
              .inAppNotification(
                integration.organizationId,
                `Your post on ${capitalize(
                  integration.providerIdentifier
                )} for ${integration.name} needs attention`,
                result.notice,
                true,
                false,
                'info'
              )
              .then(() => true),
            timer(NOTICE_TIMEOUT_MS),
          ]);
          if (!sent) {
            console.log('The notice of a published post is taking too long');
          }
        } catch (err) {
          console.log('Failed to send the notice of a published post', err);
        }
      }

      return result;
    });
  }

  @ActivityMethod()
  async inAppNotification(
    orgId: string,
    subject: string,
    message: string,
    sendEmail = false,
    digest = false,
    type: NotificationType = 'success'
  ) {
    await this._notificationService.inAppNotification(
      orgId,
      subject,
      message,
      sendEmail,
      digest,
      type
    );
  }

  @ActivityMethod()
  async globalPlugs(integration: Integration) {
    return this._postService.checkPlugs(
      integration.organizationId,
      integration.providerIdentifier,
      integration.id
    );
  }

  @ActivityMethod()
  async changeState(id: string, state: State, err?: any, body?: any) {
    await this._postService.changeState(id, state, err, body);
  }

  @ActivityMethod()
  async internalPlugs(integration: Integration, settings: any) {
    return this._postService.checkInternalPlug(
      integration,
      integration.organizationId,
      integration.id,
      settings
    );
  }

  @ActivityMethod()
  async sendWebhooks(postId: string, orgId: string, integrationId: string) {
    // Webhooks are best-effort and run after the post already published, so a
    // failure here must not fail the workflow.
    try {
      const webhooks = (await this._webhookService.getWebhooks(orgId)).filter(
        (f) => {
          return (
            f.integrations.length === 0 ||
            f.integrations.some((i) => i.integration.id === integrationId)
          );
        }
      );

      if (webhooks.length === 0) {
        return;
      }

      const post = await this._postService.getPostByForWebhookId(
        postId,
        integrationId
      );
      await Promise.all(
        webhooks.map(async (webhook) => {
          try {
            // webhook.url is validated at save time, but DNS can change
            // between then and now - pin resolution like every other
            // user-influenced outbound request.
            await fetch(webhook.url, {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
              },
              body: JSON.stringify(post),
              // @ts-ignore — undici option, not in lib.dom fetch types
              dispatcher: getSsrfSafeDispatcher(),
            });
          } catch (e) {
            /**empty**/
          }
        })
      );
    } catch (err) {
      /**empty**/
    }
  }
  @ActivityMethod()
  async processPlug(data: {
    plugId: string;
    postId: string;
    delay: number;
    totalRuns: number;
    currentRun: number;
  }) {
    return this._integrationService.processPlugs(data);
  }

  @ActivityMethod()
  async processInternalPlug(data: {
    post: string;
    originalIntegration: string;
    integration: string;
    plugName: string;
    orgId: string;
    delay: number;
    information: any;
  }) {
    await this._integrationService.processInternalPlug(data);
  }

  @ActivityMethod()
  async refreshToken(
    integration: Integration
  ): Promise<false | AuthTokenDetails> {
    const getIntegration = this._integrationManager.getSocialIntegration(
      integration.providerIdentifier
    );

    try {
      const refresh = await this._refreshIntegrationService.refresh(
        integration
      );
      if (!refresh) {
        return false;
      }

      if (getIntegration.refreshWait) {
        await timer(10000);
      }

      return refresh;
    } catch (err) {
      await this._refreshIntegrationService.setBetweenSteps(
        integration,
        (err as Error)?.message || ''
      );
      return false;
    }
  }

  @ActivityMethod()
  async refreshTokenWithCause(
    integration: Integration,
    cause: string
  ): Promise<false | AuthTokenDetails> {
    const getIntegration = this._integrationManager.getSocialIntegration(
      integration.providerIdentifier
    );

    try {
      const refresh = await this._refreshIntegrationService.refresh(
        integration,
        cause
      );
      if (!refresh) {
        return false;
      }

      if (getIntegration.refreshWait) {
        await timer(10000);
      }

      return refresh;
    } catch (err) {
      await this._refreshIntegrationService.setBetweenSteps(
        integration,
        cause || (err as Error)?.message || ''
      );
      return false;
    }
  }
}
