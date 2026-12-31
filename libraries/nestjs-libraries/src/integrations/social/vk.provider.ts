import {
  AnalyticsData,
  AuthTokenDetails,
  PostDetails,
  PostResponse,
  SocialProvider,
} from '@gitroom/nestjs-libraries/integrations/social/social.integrations.interface';
import {
  BadBody,
  RefreshToken,
  SocialAbstract,
} from '@gitroom/nestjs-libraries/integrations/social.abstract';
import dayjs from 'dayjs';
import axios from 'axios';
import FormDataNew from 'form-data';
import mime from 'mime-types';
import { Integration } from '@prisma/client';
import { hasExtension } from '@gitroom/helpers/utils/has.extension';
import { withMediaSourceStream } from '@gitroom/helpers/utils/media.source';
import { timer } from '@gitroom/helpers/utils/timer';
import {
  collectVkWallPosts,
  parseVkPositiveIntegerId,
  unwrapVkResponse,
  VkRateLimitError,
  vkPostAnalytics,
  vkWallAnalytics,
  vkWallItems,
} from './vk.response';
import {
  authenticateVkUser,
  generateVkAuthUrl,
  refreshVkUser,
  vkRefreshErrorMessage,
} from './vk.oauth';
import type { VkIdentifier } from './vk.oauth';

// VK upload servers intermittently answer 405 or return empty photo fields;
// a fresh upload server usually accepts the same file on the next attempt.
// Rejections hit ~15-20% of uploads, so a post with several photos needs
// several tries per photo to publish reliably. Same pauses as in vk-group.
// Videos are not retried: every video.save creates a new video entry.
const PHOTO_UPLOAD_RETRY_DELAYS_MS = [1000, 3000, 5000, 10000, 15000];
// VK counts requests per second, so a short pause is usually enough
const RATE_LIMIT_RETRY_DELAYS_MS = [1000, 3000, 5000];
const PHOTO_UPLOAD_FAILED = 'VK photos.getWallUploadServer media upload failed';
const PHOTO_UPLOAD_INVALID_FIELDS =
  'VK photos.getWallUploadServer returned invalid upload fields';
// An explicit ERR_UPLOAD_* code from the upload server is a rejection of the
// file itself; it is added to the message and therefore never retried.
const isTransientPhotoUploadFailure = (error: unknown) =>
  error instanceof BadBody &&
  (error.message === PHOTO_UPLOAD_FAILED ||
    error.message === PHOTO_UPLOAD_INVALID_FIELDS);

// Why the upload server refused a file: its HTTP status or the network code.
// The axios message is never used, it can name the host and the IP.
const uploadFailureReason = (error: unknown) => {
  const { response, code } = (error || {}) as {
    response?: { status?: unknown };
    code?: unknown;
  };
  if (Number.isInteger(response?.status)) {
    return ` (HTTP ${response!.status})`;
  }
  return typeof code === 'string' && /^[A-Z0-9_]{1,64}$/.test(code)
    ? ` (${code})`
    : '';
};

// The reason is kept beside the message: retries compare the message exactly
class PhotoUploadError extends BadBody {
  constructor(readonly reason: string) {
    super('vk', '{}', {} as BodyInit, PHOTO_UPLOAD_FAILED);
  }
}

export class VkProvider extends SocialAbstract implements SocialProvider {
  override maxConcurrentJob = 2; // VK has moderate API limits
  refreshCron = true;
  identifier: VkIdentifier = 'vk';
  name = 'ВКонтакте\n(личная страница)';
  toolTip =
    'Публикация на вашей личной странице. Для сообщества выберите «ВКонтакте (сообщество)»';
  isBetweenSteps = false;
  scopes = [
    'vkid.personal_info',
    'email',
    'wall',
    'status',
    'docs',
    'photos',
    'video',
  ];

  editor = 'normal' as const;
  maxLength() {
    return 16384;
  }

  private badResponse(method: string, detail: string): never {
    throw new BadBody(
      'vk',
      '{}',
      {} as BodyInit,
      `VK ${method} returned ${detail}`
    );
  }

  // Repeats a call only when VK answers error 6. A network failure is never
  // repeated: VK may have published the post before the connection broke.
  // When the pauses are over it throws BadBody, because after a plain error the
  // workflow runs the whole publication again and saves the photos again.
  private async callVk<T>(
    method: string,
    request: () => Promise<Response>
  ): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      try {
        return unwrapVkResponse<T>(await (await request()).json(), method);
      } catch (error) {
        if (!(error instanceof VkRateLimitError)) {
          throw error;
        }
        if (attempt >= RATE_LIMIT_RETRY_DELAYS_MS.length) {
          throw new BadBody(
            'vk',
            JSON.stringify({ code: 6 }),
            {} as BodyInit,
            `${error.message} (too many requests per second)`
          );
        }
        console.warn(`[vk] ${method} hit the rate limit, retrying`);
        await timer(RATE_LIMIT_RETRY_DELAYS_MS[attempt]);
      }
    }
  }

  private parseUploadUrl(value: unknown, method: string): string {
    if (typeof value !== 'string' || !value.trim()) {
      this.badResponse(method, 'invalid upload URL');
    }

    let url: URL;
    try {
      url = new URL(value);
    } catch {
      this.badResponse(method, 'invalid upload URL');
    }
    if (url.protocol !== 'https:' && url.protocol !== 'http:') {
      this.badResponse(method, 'invalid upload URL');
    }

    return value;
  }

  private parsePhotoUploadResponse(payload: unknown): {
    photo: string;
    server: string;
    hash: string;
  } {
    if (!payload || typeof payload !== 'object') {
      this.badResponse('photos.getWallUploadServer', 'invalid upload fields');
    }

    const value = payload as Record<string, unknown>;
    if (
      typeof value.photo !== 'string' ||
      !value.photo.trim() ||
      value.photo.trim() === '[]' ||
      typeof value.hash !== 'string' ||
      !value.hash.trim()
    ) {
      const code =
        typeof value.error === 'string' && /^[A-Z0-9_]{1,64}$/.test(value.error)
          ? value.error
          : undefined;
      this.badResponse(
        'photos.getWallUploadServer',
        code ? `invalid upload fields (${code})` : 'invalid upload fields'
      );
    }

    return {
      photo: value.photo,
      server: parseVkPositiveIntegerId(
        value.server,
        'photos.getWallUploadServer',
        'upload server ID'
      ),
      hash: value.hash,
    };
  }

  refreshErrorMessage(err: unknown): string | undefined {
    return vkRefreshErrorMessage(err);
  }

  async refreshToken(refresh: string): Promise<AuthTokenDetails> {
    const user = await refreshVkUser({
      refresh,
      scopes: this.scopes,
      fetcher: (url, options) => this.fetch(url, options),
    });

    return {
      id: user.userId,
      name: user.name,
      accessToken: user.accessToken,
      refreshToken: user.refreshToken,
      expiresIn: user.expiresIn,
      picture: user.picture,
      username: user.username,
    };
  }

  async generateAuthUrl() {
    return generateVkAuthUrl({
      identifier: this.identifier,
      scopes: this.scopes,
    });
  }

  async authenticate(params: {
    code: string;
    codeVerifier: string;
    refresh?: string;
  }) {
    const user = await authenticateVkUser({
      identifier: this.identifier,
      code: params.code,
      codeVerifier: params.codeVerifier,
      fetcher: (url, options) => this.fetch(url, options),
    });

    return {
      id: user.userId,
      name: user.name,
      accessToken: user.accessToken,
      refreshToken: user.refreshToken,
      expiresIn: user.expiresIn,
      picture: user.picture,
      username: user.username,
    };
  }

  private async uploadToServer(
    userId: string,
    accessToken: string,
    mediaPath: string,
    isVideo: boolean
  ): Promise<{ value: unknown; videoId?: string }> {
    const method = isVideo ? 'video.save' : 'photos.getWallUploadServer';
    const slash = mediaPath.split('/').at(-1);
    let sourceOpened = false;
    let uploaded: { value: unknown; videoId?: string };
    try {
      uploaded = await withMediaSourceStream(
        mediaPath,
        {},
        async ({ stream, size }) => {
          sourceOpened = true;
          const upload = await this.callVk<unknown>(method, () =>
            this.fetch(
              isVideo
                ? `https://api.vk.com/method/video.save?access_token=${accessToken}&v=5.251`
                : `https://api.vk.com/method/photos.getWallUploadServer?owner_id=${userId}&access_token=${accessToken}&v=5.251`
            )
          );
          if (!upload || typeof upload !== 'object') {
            this.badResponse(method, 'invalid upload response');
          }
          const uploadResponse = upload as Record<string, unknown>;
          const uploadUrl = this.parseUploadUrl(
            uploadResponse.upload_url,
            method
          );
          const videoId = isVideo
            ? parseVkPositiveIntegerId(
                uploadResponse.video_id,
                'video.save',
                'video ID'
              )
            : undefined;
          const formData = new FormDataNew();
          formData.append('photo', stream, {
            filename: slash,
            contentType: mime.lookup(slash!) || '',
            knownLength: size,
          });
          try {
            const headers = formData.getHeaders();
            if (size !== undefined) {
              headers['Content-Length'] = String(formData.getLengthSync());
            }
            const value = (
              await axios.post(uploadUrl, formData, {
                headers,
              })
            ).data;
            return { value, videoId };
          } catch (error) {
            if (!isVideo) {
              throw new PhotoUploadError(uploadFailureReason(error));
            }
            throw new BadBody(
              'vk',
              '{}',
              {} as BodyInit,
              `VK ${method} media upload failed`
            );
          }
        }
      );
    } catch (error) {
      if (error instanceof BadBody) throw error;
      if (sourceOpened) throw error;
      throw new BadBody(
        'vk',
        '{}',
        {} as BodyInit,
        `VK ${method} media download failed`
      );
    }

    return uploaded;
  }

  protected async uploadMedia(
    userId: string,
    accessToken: string,
    post: PostDetails
  ): Promise<{ id: string; type: string }[]> {
    // One at a time: parallel uploads hit the VK limit of requests per second
    const uploaded: { id: string; type: string }[] = [];
    for (const media of post?.media || []) {
      const isVideo = hasExtension(media.path, 'mp4');
      if (isVideo) {
        const { videoId } = await this.uploadToServer(
          userId,
          accessToken,
          media.path,
          true
        );
        uploaded.push({
          id: videoId!,
          type: 'video',
        });
        continue;
      }

      let photoUpload:
        | { photo: string; server: string; hash: string }
        | undefined;
      for (let attempt = 0; !photoUpload; attempt++) {
        try {
          const { value } = await this.uploadToServer(
            userId,
            accessToken,
            media.path,
            false
          );
          photoUpload = this.parsePhotoUploadResponse(value);
        } catch (error) {
          if (!isTransientPhotoUploadFailure(error)) {
            throw error;
          }
          if (attempt >= PHOTO_UPLOAD_RETRY_DELAYS_MS.length) {
            throw error instanceof PhotoUploadError
              ? new BadBody(
                  'vk',
                  '{}',
                  {} as BodyInit,
                  `${error.message}${error.reason}`
                )
              : error;
          }
          console.warn(
            `[vk] photo upload attempt ${attempt + 1} failed, retrying`
          );
          await timer(PHOTO_UPLOAD_RETRY_DELAYS_MS[attempt]);
        }
      }
      const formSend = new FormData();
      formSend.append('photo', photoUpload.photo);
      formSend.append('server', photoUpload.server);
      formSend.append('hash', photoUpload.hash);

      const savedPhoto = await this.callVk<unknown>(
        'photos.saveWallPhoto',
        () =>
          this.fetch(
            `https://api.vk.com/method/photos.saveWallPhoto?access_token=${accessToken}&v=5.251`,
            {
              method: 'POST',
              body: formSend,
            }
          )
      );
      if (!Array.isArray(savedPhoto)) {
        this.badResponse('photos.saveWallPhoto', 'invalid photo response');
      }
      const photoId = parseVkPositiveIntegerId(
        savedPhoto[0]?.id,
        'photos.saveWallPhoto',
        'photo ID'
      );

      uploaded.push({
        id: photoId,
        type: 'photo',
      });
    }
    return uploaded;
  }

  async post(
    userId: string,
    accessToken: string,
    postDetails: PostDetails[]
  ): Promise<PostResponse[]> {
    const [firstPost] = postDetails;

    // Upload media for the first post
    const mediaList = await this.uploadMedia(userId, accessToken, firstPost);

    const body = new FormData();
    body.append('message', firstPost.message);

    if (mediaList.length) {
      body.append(
        'attachments',
        mediaList.map((p) => `${p.type}${userId}_${p.id}`).join(',')
      );
    }

    const wallPost = await this.callVk<{ post_id?: number | string }>(
      'wall.post',
      () =>
        this.fetch(
          `https://api.vk.com/method/wall.post?v=5.251&access_token=${accessToken}&client_id=${process.env.VK_ID}`,
          {
            method: 'POST',
            body,
          }
        )
    );
    const publishedPostId = parseVkPositiveIntegerId(
      wallPost.post_id,
      'wall.post',
      'post ID'
    );

    return [
      {
        id: firstPost.id,
        postId: publishedPostId,
        releaseURL: `https://vk.com/feed?w=wall${userId}_${publishedPostId}`,
        status: 'completed',
      },
    ];
  }

  async comment(
    userId: string,
    postId: string,
    lastCommentId: string | undefined,
    accessToken: string,
    postDetails: PostDetails[],
    integration: Integration
  ): Promise<PostResponse[]> {
    const [commentPost] = postDetails;

    // Upload media for the comment
    const mediaList = await this.uploadMedia(userId, accessToken, commentPost);

    const body = new FormData();
    body.append('message', commentPost.message);
    body.append('post_id', postId);

    if (mediaList.length) {
      body.append(
        'attachments',
        mediaList.map((p) => `${p.type}${userId}_${p.id}`).join(',')
      );
    }

    const wallComment = await this.callVk<{ comment_id?: number | string }>(
      'wall.createComment',
      () =>
        this.fetch(
          `https://api.vk.com/method/wall.createComment?v=5.251&access_token=${accessToken}&client_id=${process.env.VK_ID}`,
          {
            method: 'POST',
            body,
          }
        )
    );
    const publishedCommentId = parseVkPositiveIntegerId(
      wallComment.comment_id,
      'wall.createComment',
      'comment ID'
    );

    return [
      {
        id: commentPost.id,
        postId: publishedCommentId,
        releaseURL: `https://vk.com/feed?w=wall${userId}_${postId}`,
        status: 'completed',
      },
    ];
  }

  private async callAnalyticsVk(
    method: string,
    accessToken: string,
    params: Record<string, string>
  ) {
    const query = new URLSearchParams({
      ...params,
      access_token: accessToken,
      v: '5.251',
    });
    return unwrapVkResponse<unknown>(
      await (
        await this.fetch(`https://api.vk.com/method/${method}?${query}`)
      ).json(),
      method
    );
  }

  async analytics(
    id: string,
    accessToken: string,
    date: number
  ): Promise<AnalyticsData[]> {
    try {
      const since = dayjs()
        .subtract(date - 1, 'day')
        .startOf('day')
        .unix();
      const [users, posts] = await Promise.all([
        this.callAnalyticsVk('users.get', accessToken, {
          fields: 'followers_count',
        }),
        collectVkWallPosts(
          (offset) =>
            this.callAnalyticsVk('wall.get', accessToken, {
              owner_id: id,
              count: '100',
              offset: String(offset),
            }),
          since
        ),
      ]);
      const followers = Number(
        (Array.isArray(users) ? users[0] : undefined)?.followers_count
      );

      return vkWallAnalytics(
        posts,
        date,
        Number.isFinite(followers)
          ? { label: 'Subscribers', total: followers }
          : undefined
      );
    } catch (err) {
      if (err instanceof RefreshToken) throw err;
      console.error(
        'Error fetching VK analytics:',
        (err as Error)?.message || err
      );
      // Throw so checkAnalytics doesn't cache the empty result for an hour.
      throw err;
    }
  }

  // post() stores the bare wall post ID; the wall owner is the user itself
  async postAnalytics(
    integrationId: string,
    accessToken: string,
    postId: string,
    fromDate: number
  ): Promise<AnalyticsData[]> {
    try {
      const posts = postId.includes('_')
        ? postId
        : `${integrationId}_${postId}`;
      const [post] = vkWallItems(
        await this.callAnalyticsVk('wall.getById', accessToken, { posts })
      );
      return vkPostAnalytics(post);
    } catch (err) {
      if (err instanceof RefreshToken) throw err;
      console.error(
        'Error fetching VK post analytics:',
        (err as Error)?.message || err
      );
      return [];
    }
  }
}
