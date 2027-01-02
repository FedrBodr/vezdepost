import {
  AnalyticsData,
  AuthTokenDetails,
  PostDetails,
  PostResponse,
  SocialProvider,
} from '@gitroom/nestjs-libraries/integrations/social/social.integrations.interface';
import { makeSecureId } from '@gitroom/nestjs-libraries/services/make.secure.id';
import dayjs from 'dayjs';
import {
  BadBody,
  SocialAbstract,
  ValidityMedia,
} from '@gitroom/nestjs-libraries/integrations/social.abstract';
import { Integration } from '@prisma/client';
import { Bot, MaxError } from '@maxhub/max-bot-api';
import {
  getMediaSourceMetadata,
  readMediaSourceBuffer,
} from '@gitroom/helpers/utils/media.source';
import { timer } from '@gitroom/helpers/utils/timer';
import {
  MAX_TEXT_LIMIT,
  maxTextTooLongMessage,
  splitMaxMessageHtml,
  toMaxMessageHtml,
} from '@gitroom/helpers/utils/max.constraints';
import {
  KeyValueStore,
  redisKeyValueStore,
} from '@gitroom/nestjs-libraries/integrations/social/telegram.kv.store';
import {
  isConnectionCandidate,
  rememberChatConnection,
  takeVerifiedChat,
} from '@gitroom/nestjs-libraries/integrations/social/chat.connection.store';
import { MaxUpdatesHub } from '@gitroom/nestjs-libraries/integrations/social/max.updates.hub';

// Bot token is permanent (like Telegram's). Constructing with an unset token
// must not throw at import time so other providers keep loading.
const bot = new Bot(process.env.MAX_TOKEN || '');
const frontendURL = process.env.FRONTEND_URL || 'http://localhost:5000';
// The SDK fetch has no timeout; analytics and the connection window must not
// hang the caller.
const REQUEST_TIMEOUT_MS = 10000;
// dev.max.ru/docs-api/methods/POST/uploads: a video is up to 250 MB
const MAX_VIDEO_BYTES = 250 * 1024 * 1024;
const VIDEO_TOO_LARGE =
  'MAX принимает видео до 250 МБ. Сожмите файл или уберите его из поста.';
const isTooLarge = (error: any) => /too large/i.test(error?.message || '');
// Local-storage paths are relative; make them absolute for the SDK upload.
const mediaUrl = (path: string) =>
  path.startsWith('http') ? path : `${frontendURL}${path}`;
// MAX processes uploaded video asynchronously: sending before it is ready
// fails with "attachment.not.ready". Back off for ~75 s in total, then give up.
const ATTACHMENT_NOT_READY = 'attachment.not.ready';
const ATTACHMENT_RETRY_DELAYS_MS = [
  1000, 2000, 4000, 8000, 15000, 15000, 15000, 15000,
];
// MAX rejects text over its limit with a 400 like
// "Field 'text' size (5598) must be at most 4000" (counted on the HTML sent).
const TEXT_TOO_LONG = /Field 'text' size \((\d+)\) must be at most (\d+)/;

export type MaxConnectionStatus =
  | 'waiting'
  | 'ready'
  | 'bot_not_admin'
  | 'missing_permissions'
  | 'max_error';

export type MaxConnectionResult =
  // sentToDialog: the command came to the bot instead of the group or channel
  | { status: 'waiting'; sentToDialog?: true }
  | { status: 'ready'; chatId: number }
  | {
      status: 'bot_not_admin' | 'missing_permissions';
      candidateChatId: number;
    }
  | { status: 'max_error' };

type MaxMembership = {
  is_admin?: boolean;
  permissions?: string[] | null;
};

export { parseMaxConnectionMessage } from '@gitroom/nestjs-libraries/integrations/social/max.updates.hub';

export const evaluateMaxPermissions = (
  member: MaxMembership
): Extract<
  MaxConnectionStatus,
  'ready' | 'bot_not_admin' | 'missing_permissions'
> => {
  if (member.is_admin !== true) {
    return 'bot_not_admin';
  }
  const permissions = member.permissions || [];
  if (
    !permissions.includes('read_all_messages') ||
    !permissions.includes('write')
  ) {
    return 'missing_permissions';
  }
  return 'ready';
};

export class MaxProvider extends SocialAbstract implements SocialProvider {
  constructor(
    private readonly botClient: Bot['api'] = bot.api,
    private readonly connectionStore: KeyValueStore = redisKeyValueStore,
    private readonly updatesHub = new MaxUpdatesHub(botClient, connectionStore)
  ) {
    super();
  }

  override maxConcurrentJob = 3; // ~30 rps API limit; keep concurrency moderate
  identifier = 'max';
  name = 'MAX';
  isBetweenSteps = false;
  isWeb3 = true; // routes the "Add channel" UI to the web3 custom-connect component
  scopes = [] as string[]; // bot token; no OAuth scopes
  editor = 'html' as const;

  maxLength() {
    return 4000;
  }

  override async checkValidity(
    posts: Array<ValidityMedia[]>
  ): Promise<string | true> {
    for (const { path, type } of (posts || []).flat()) {
      if (type !== 'video' || !path) continue;
      try {
        await getMediaSourceMetadata(mediaUrl(path), {
          maxBytes: MAX_VIDEO_BYTES,
        });
      } catch (error) {
        // An unreachable file is reported by the publication itself
        if (isTooLarge(error)) return VIDEO_TOO_LARGE;
      }
    }
    return true;
  }

  // Token is permanent — no refresh, mirrors TelegramProvider.
  async refreshToken(): Promise<AuthTokenDetails> {
    return {
      refreshToken: '',
      expiresIn: 0,
      accessToken: '',
      id: '',
      name: '',
      picture: '',
      username: '',
    };
  }

  async generateAuthUrl() {
    const state = makeSecureId(17);
    // The nonce doubles as codeVerifier so authenticate can find the verified chat.
    return { url: state, codeVerifier: state, state };
  }

  private async verifyConnection(
    nonce: string,
    chatId: number
  ): Promise<MaxConnectionResult> {
    const [, membership] = await this.withTimeout(
      Promise.all([
        this.botClient.getChat(chatId),
        this.botClient.getChatMembership(chatId),
      ])
    );
    const status = evaluateMaxPermissions(membership);
    const result: MaxConnectionResult =
      status === 'ready'
        ? { status, chatId }
        : { status, candidateChatId: chatId };
    await rememberChatConnection(this.connectionStore, 'max', nonce, result);
    return result;
  }

  async getBotId(query: {
    /** Legacy client marker; ignored since updates are read through the hub. */
    id?: number;
    word: string;
    chatId?: number;
  }): Promise<MaxConnectionResult> {
    try {
      if (query.chatId !== undefined) {
        // Re-checking permissions is allowed only for the chat that posted the nonce.
        if (
          !(await isConnectionCandidate(
            this.connectionStore,
            'max',
            query.word,
            query.chatId
          ))
        ) {
          return { status: 'waiting' };
        }
        return await this.verifyConnection(query.word, query.chatId);
      }

      // A command found earlier does not depend on this read of the queue.
      const pollError = await this.updatesHub.poll().then(
        () => undefined,
        (error) => error || new Error('MAX updates are not available')
      );
      const { chatId, sentToDialog } =
        await this.updatesHub.findConnectionCommand(query.word);
      if (chatId !== undefined) {
        return await this.verifyConnection(query.word, chatId);
      }
      if (pollError) {
        throw pollError;
      }

      return { status: 'waiting', ...(sentToDialog ? { sentToDialog } : {}) };
    } catch (error) {
      console.error('Failed to verify MAX connection:', error);
      return { status: 'max_error' };
    }
  }

  async authenticate(params: {
    code: string;
    codeVerifier: string;
    refresh?: string;
  }) {
    if (
      !(await takeVerifiedChat(
        this.connectionStore,
        'max',
        params.codeVerifier,
        params.code
      ))
    ) {
      return 'MAX connection expired. Start again.';
    }
    const chat: any = await this.botClient.getChat(Number(params.code));

    return {
      id: String(chat?.chat_id ?? params.code),
      name: chat?.title ?? 'MAX Channel',
      accessToken: String(params.code), // store chat_id as accessToken (like Telegram)
      refreshToken: '',
      expiresIn: dayjs().add(200, 'year').unix() - dayjs().unix(),
      picture: chat?.icon?.url ?? '',
      username: chat?.link ?? '',
    };
  }

  // Bounded: the whole file is held in memory for the upload.
  private async readVideo(url: string) {
    try {
      return await readMediaSourceBuffer(url, { maxBytes: MAX_VIDEO_BYTES });
    } catch (error) {
      if (!isTooLarge(error)) throw error;
      throw new BadBody('max-error', '{}', Buffer.from('{}'), VIDEO_TOO_LARGE);
    }
  }

  private async buildAttachments(media: PostDetails['media']) {
    const files = media || [];
    const attachments: any[] = [];
    for (const m of files) {
      const url = mediaUrl(m.path);
      // Upload media as bytes rather than by URL: uploadImage({ url }) is a
      // passthrough — MAX only fetches the URL at send time and rejects
      // plain-http / non-standard-port sources with "Failed to upload
      // image.", while uploadVideo has no { url } variant at all. Fetching
      // into a Buffer ourselves works with any storage the server can read.
      const buffer = await (m.type === 'video'
        ? this.readVideo(url)
        : readMediaSourceBuffer(url));
      const attachment =
        m.type === 'video'
          ? await this.botClient.uploadVideo({ source: buffer })
          : await this.botClient.uploadImage({ source: buffer });
      // uploadVideo/uploadImage return class instances (VideoAttachment /
      // ImageAttachment) whose wire shape is produced by `.toJson()` —
      // NOT the JS-standard `.toJSON()`. The SDK's client does a plain
      // `JSON.stringify(body)` with no special-casing, so pushing the raw
      // instance would serialize its own properties (e.g. {token}) instead
      // of the required `{ type, payload }` wrapper. Serialize explicitly.
      attachments.push(attachment.toJson());
    }
    return attachments;
  }

  private async sendMessage(
    accessToken: string,
    post: PostDetails,
    replyMid?: string
  ) {
    const texts = splitMaxMessageHtml(toMaxMessageHtml(post.message));
    // Checked before anything is sent, so a post never goes out halfway
    // because of a part that can not fit.
    const tooLong = texts.find((text) => text.length > MAX_TEXT_LIMIT.max);
    if (tooLong) {
      throw new BadBody(
        'max-error',
        JSON.stringify({ size: tooLong.length }),
        Buffer.from('{}'),
        maxTextTooLongMessage(tooLong.length, MAX_TEXT_LIMIT.max)
      );
    }
    const attachments = await this.buildAttachments(post.media);

    const { message }: any = await this.sendWhenAttachmentsReady(
      Number(accessToken),
      {
        text: texts[0],
        format: 'html',
        ...(replyMid ? { link: { type: 'reply', mid: replyMid } } : {}),
        ...(attachments.length ? { attachments } : {}),
      }
    );

    for (let sent = 1; sent < texts.length; sent++) {
      try {
        await this.sendWhenAttachmentsReady(Number(accessToken), {
          text: texts[sent],
          format: 'html',
        });
      } catch (error: any) {
        // The first messages are already in the channel. Any other error would
        // make the workflow publish the whole post again and duplicate them.
        const reason =
          error instanceof MaxError ? error.description : error?.message;
        throw new BadBody(
          'max-error',
          JSON.stringify({ sent, total: texts.length, message: reason }),
          Buffer.from('{}'),
          `Пост вышел в MAX не полностью: опубликовано сообщений — ${sent} из ${
            texts.length
          }, отправка следующего не удалась${
            reason ? ` (${reason})` : ''
          }. Не публикуйте пост целиком ещё раз, иначе начало повторится: проверьте канал и отправьте недостающий текст отдельным постом.`,
          error instanceof MaxError ? error.status : undefined
        );
      }
    }

    // Comments and analytics refer to the first message.
    return message?.body?.mid ?? message?.mid;
  }

  // sendMessageToChat retries "attachment.not.ready" every second without
  // a limit, so a video MAX never finishes processing would hang the job.
  // The raw endpoint surfaces the error and the retry is bounded here.
  private async sendWhenAttachmentsReady(chatId: number, body: any) {
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.botClient.raw.post('messages', {
          query: { chat_id: chatId },
          body,
        } as any);
      } catch (error) {
        const tooLong =
          error instanceof MaxError && error.status === 400
            ? TEXT_TOO_LONG.exec(error.description || '')
            : null;
        if (tooLong) {
          // Retrying the same text can never succeed: show the reason.
          const { code, description, status } = error as MaxError;
          throw new BadBody(
            'max-error',
            JSON.stringify({ code, message: description }),
            Buffer.from(description || ''),
            maxTextTooLongMessage(Number(tooLong[1]), Number(tooLong[2])),
            status
          );
        }
        if (
          !(error instanceof MaxError) ||
          error.code !== ATTACHMENT_NOT_READY ||
          attempt >= ATTACHMENT_RETRY_DELAYS_MS.length
        ) {
          throw error;
        }
        await timer(ATTACHMENT_RETRY_DELAYS_MS[attempt]);
      }
    }
  }

  async post(
    id: string,
    accessToken: string, // = chat_id of the channel
    postDetails: PostDetails[]
  ): Promise<PostResponse[]> {
    const [firstPost] = postDetails;
    const mid = await this.sendMessage(accessToken, firstPost);
    if (!mid) return [];

    return [
      {
        id: firstPost.id,
        postId: String(mid),
        releaseURL: `https://max.ru/${id}`,
        status: 'completed',
      },
    ];
  }

  private async withTimeout<T>(request: Promise<T>): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        request,
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new Error('MAX request timed out')),
            REQUEST_TIMEOUT_MS
          );
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  // MAX exposes only a current views counter (stat.views, channel posts) —
  // no history, so a single point dated today is returned.
  async postAnalytics(
    integrationId: string,
    accessToken: string,
    postId: string,
    fromDate: number
  ): Promise<AnalyticsData[]> {
    const today = dayjs().format('YYYY-MM-DD');
    try {
      const message: any = await this.withTimeout(
        this.botClient.getMessage(postId)
      );
      const views = message?.stat?.views;
      if (typeof views !== 'number') {
        return [];
      }
      return [
        {
          label: 'Views',
          percentageChange: 0,
          data: [{ total: String(views), date: today }],
        },
      ];
    } catch (err: any) {
      console.error('Error fetching MAX post analytics:', err?.message || err);
      return [];
    }
  }

  // accessToken stores the channel chat_id (see authenticate).
  async analytics(
    id: string,
    accessToken: string,
    date: number
  ): Promise<AnalyticsData[]> {
    const today = dayjs().format('YYYY-MM-DD');
    try {
      const chat: any = await this.withTimeout(
        this.botClient.getChat(Number(accessToken))
      );
      const subscribers = chat?.participants_count;
      if (typeof subscribers !== 'number') {
        return [];
      }
      return [
        {
          label: 'Subscribers',
          percentageChange: 0,
          data: [{ total: String(subscribers), date: today }],
        },
      ];
    } catch (err: any) {
      console.error('Error fetching MAX analytics:', err?.message || err);
      // Throw so checkAnalytics doesn't cache the empty result for an hour.
      throw err;
    }
  }

  async comment(
    id: string,
    postId: string,
    lastCommentId: string | undefined,
    accessToken: string,
    postDetails: PostDetails[],
    integration: Integration
  ): Promise<PostResponse[]> {
    const [commentPost] = postDetails;
    const mid = await this.sendMessage(
      accessToken,
      commentPost,
      lastCommentId || postId
    );
    if (!mid) return [];

    return [
      {
        id: commentPost.id,
        postId: String(mid),
        releaseURL: `https://max.ru/${id}`,
        status: 'completed',
      },
    ];
  }
}
