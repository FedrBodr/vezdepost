import {
  AnalyticsData,
  AuthTokenDetails,
  FetchPageInformationResult,
  PostDetails,
  PostResponse,
  SocialProvider,
} from '@gitroom/nestjs-libraries/integrations/social/social.integrations.interface';
import {
  BadBody,
  RefreshToken,
  SocialAbstract,
  ValidityMedia,
} from '@gitroom/nestjs-libraries/integrations/social.abstract';
import { Integration } from '@prisma/client';
import axios from 'axios';
import dayjs from 'dayjs';
import FormDataNew from 'form-data';
import mime from 'mime-types';
import {
  authenticateVkUser,
  generateVkAuthUrl,
  refreshVkUser,
  vkRefreshErrorMessage,
} from './vk.oauth';
import type { VkIdentifier } from './vk.oauth';
import { withMediaSourceStream } from '@gitroom/helpers/utils/media.source';
import { timer } from '@gitroom/helpers/utils/timer';
import {
  VK_GROUP_LEGACY_TOKEN_RECONNECT,
  VK_GROUP_PHOTO_ACCESS_MISSING,
  VK_GROUP_SELECTED_COMMUNITY_NOT_MANAGED,
  VK_GROUP_VIDEO_ACCESS_MISSING,
  VK_GROUP_VIDEO_UPLOAD_FAILED,
} from './vk.group.errors';
import {
  collectVkWallPosts,
  vkGroupStatsAnalytics,
  vkPostAnalytics,
  vkWallAnalytics,
  vkWallItems,
} from './vk.response';

const TOO_MANY_MEDIA =
  '«ВКонтакте (сообщество)» принимает не больше 10 фотографий и видео в одном посте.';
const UNSUPPORTED_MEDIA =
  '«ВКонтакте (сообщество)» принимает только фотографии и видео MP4. Уберите другие вложения.';
const COMMENT_MEDIA =
  '«ВКонтакте (сообщество)» не принимает вложения в комментариях. Уберите их или перенесите в основной пост.';
// VK upload servers intermittently answer 405 or return empty photo fields;
// a fresh upload server usually accepts the same file on the next attempt.
// Rejections hit ~15-20% of uploads, so a 9-photo post needs several tries
// per photo to publish reliably.
// Videos are not retried: every video.save creates a new video entry.
const PHOTO_UPLOAD_RETRY_DELAYS_MS = [1000, 3000, 5000, 10000, 15000];
// VK API: 7 no permission, 15 and 204 access denied, 27 a community key in
// place of the user token video.save requires.
const VIDEO_ACCESS_ERROR_CODES = [7, 15, 27, 204];
const PHOTO_UPLOAD_FAILED = 'VK Group photo upload failed';
const PHOTO_UPLOAD_INVALID_FIELDS =
  'VK Group photo upload returned invalid fields';
const isTransientPhotoUploadFailure = (error: unknown) =>
  error instanceof BadBody &&
  (error.message === PHOTO_UPLOAD_FAILED ||
    error.message === PHOTO_UPLOAD_INVALID_FIELDS);
const isUnsupportedAttachmentPath = (path: string) =>
  /\.(?:mov|avi|mkv|webm|m4v|pdf|docx?|xlsx?|pptx?|txt|rtf|csv|zip|rar|7z|tar|gz)(?:[?#].*)?$/i.test(
    path || ''
  );
const isVideoPath = (path: string) => /\.mp4(?:[?#].*)?$/i.test(path || '');
// Only MP4 is published as video, matching the personal page provider; the
// normalized type and the path extension must agree.
const isUnsupportedMedia = (media: { path: string; type?: string }) =>
  isUnsupportedAttachmentPath(media.path) ||
  isVideoPath(media.path) !== (media.type === 'video') ||
  (!!media.type && media.type !== 'image' && media.type !== 'video');

export type VkManagedCommunity = {
  id: string;
  page: string;
  username: string;
  name: string;
  picture: string;
};

export class VkGroupProvider extends SocialAbstract implements SocialProvider {
  override maxConcurrentJob = 2;
  refreshCron = true;
  identifier: VkIdentifier = 'vk-group';
  name = 'ВКонтакте\n(сообщество)';
  toolTip = 'Публикация в сообществе или паблике, где вы администратор';
  isBetweenSteps = true;
  scopes = ['vkid.personal_info', 'wall', 'photos', 'video', 'groups', 'stats'];
  editor = 'normal' as const;
  maxLength() {
    return 16384;
  }

  override async checkValidity(
    posts: Array<ValidityMedia[]>
  ): Promise<string | true> {
    const [mainPost = [], ...comments] = posts || [];
    if (comments.some((comment) => comment.length > 0)) {
      return COMMENT_MEDIA;
    }
    if (mainPost.some(isUnsupportedMedia)) {
      return UNSUPPORTED_MEDIA;
    }
    if (mainPost.length > 10) {
      return TOO_MANY_MEDIA;
    }
    return true;
  }

  async generateAuthUrl() {
    return generateVkAuthUrl({
      identifier: this.identifier,
      scopes: this.scopes,
    });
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

  private async callVk(
    method: string,
    accessToken: string,
    params: Record<string, string> = {}
  ) {
    const body = new FormData();
    body.append('access_token', accessToken);
    body.append('v', '5.251');
    Object.entries(params).forEach(([key, value]) => body.append(key, value));

    return (
      await this.fetch(`https://api.vk.com/method/${method}`, {
        method: 'POST',
        body,
      })
    ).json();
  }

  private badGroupResponse(message: string, code?: number): never {
    throw new BadBody(
      this.identifier,
      code === undefined ? '{}' : JSON.stringify({ code }),
      {} as BodyInit,
      message
    );
  }

  private unwrapGroupResponse<T>(payload: unknown, method: string): T {
    const envelope =
      payload && typeof payload === 'object'
        ? (payload as {
            response?: T;
            error?: { error_code?: unknown } | unknown;
          })
        : {};

    if (envelope.error !== undefined && envelope.error !== null) {
      const rawCode =
        typeof envelope.error === 'object'
          ? (envelope.error as { error_code?: unknown }).error_code
          : undefined;
      const parsedCode = Number(rawCode);
      const code =
        Number.isFinite(parsedCode) && Number.isInteger(parsedCode)
          ? parsedCode
          : 0;
      const message = `VK ${method} failed with error ${code}`;

      if (code === 5) {
        throw new RefreshToken(
          this.identifier,
          JSON.stringify({ code }),
          {} as BodyInit,
          message
        );
      }
      if (code === 27 && method.startsWith('photos.')) {
        this.badGroupResponse(VK_GROUP_LEGACY_TOKEN_RECONNECT, code);
      }
      if (code === 15 && method.startsWith('photos.')) {
        this.badGroupResponse(VK_GROUP_PHOTO_ACCESS_MISSING, code);
      }
      if (
        method.startsWith('video.') &&
        VIDEO_ACCESS_ERROR_CODES.includes(code)
      ) {
        this.badGroupResponse(VK_GROUP_VIDEO_ACCESS_MISSING, code);
      }
      this.badGroupResponse(message, code);
    }

    if (envelope.response === undefined || envelope.response === null) {
      this.badGroupResponse(`VK ${method} returned no response`);
    }
    return envelope.response;
  }

  private parsePositiveId(
    value: unknown,
    method: string,
    field: string
  ): string {
    if (
      typeof value === 'number' &&
      Number.isFinite(value) &&
      Number.isInteger(value) &&
      Number.isSafeInteger(value) &&
      value > 0
    ) {
      return String(value);
    }
    if (
      typeof value === 'string' &&
      /^\d+$/.test(value) &&
      /[1-9]/.test(value)
    ) {
      return value;
    }
    this.badGroupResponse(`VK ${method} returned invalid ${field}`);
  }

  private parseSignedId(value: unknown, method: string, field: string): string {
    if (
      typeof value === 'number' &&
      Number.isFinite(value) &&
      Number.isInteger(value) &&
      Number.isSafeInteger(value) &&
      value !== 0
    ) {
      return String(value);
    }
    if (
      typeof value === 'string' &&
      /^-?\d+$/.test(value) &&
      /[1-9]/.test(value)
    ) {
      return value;
    }
    this.badGroupResponse(`VK ${method} returned invalid ${field}`);
  }

  private parseHttpsUploadUrl(
    value: unknown,
    method = 'photos.getWallUploadServer'
  ): string {
    const invalid = `VK ${method} returned an invalid HTTPS upload URL`;
    if (typeof value !== 'string' || !value.trim()) {
      this.badGroupResponse(invalid);
    }

    let url: URL;
    try {
      url = new URL(value);
    } catch {
      this.badGroupResponse(invalid);
    }
    if (url.protocol !== 'https:' || url.username || url.password) {
      this.badGroupResponse(invalid);
    }
    return value;
  }

  private async callPhotoVk<T>(
    method: 'photos.getWallUploadServer' | 'photos.saveWallPhoto',
    accessToken: string,
    params: Record<string, string>
  ): Promise<T> {
    return this.callGroupVk(method, accessToken, params);
  }

  private async callGroupVk<T>(
    method: string,
    accessToken: string,
    params: Record<string, string> = {}
  ): Promise<T> {
    let payload: unknown;
    try {
      payload = await this.callVk(method, accessToken, params);
    } catch {
      this.badGroupResponse(`VK ${method} request failed`);
    }
    return this.unwrapGroupResponse<T>(payload, method);
  }

  private parsePhotoUploadFields(payload: unknown): {
    photo: string;
    server: string;
    hash: string;
  } {
    if (!payload || typeof payload !== 'object') {
      this.badPhotoUploadFields(payload);
    }
    const value = payload as Record<string, unknown>;
    if (
      typeof value.photo !== 'string' ||
      !value.photo.trim() ||
      value.photo.trim() === '[]' ||
      typeof value.hash !== 'string' ||
      !value.hash.trim()
    ) {
      this.badPhotoUploadFields(payload);
    }

    let server: string;
    try {
      server = this.parsePositiveId(
        value.server,
        'photos.getWallUploadServer',
        'upload server ID'
      );
    } catch {
      this.badGroupResponse(PHOTO_UPLOAD_INVALID_FIELDS);
    }
    return { photo: value.photo, server, hash: value.hash };
  }

  // The upload server answers with its own error codes (ERR_UPLOAD_...) and
  // an empty photo list instead of an API error envelope. Surface only that
  // code and the field shape: photo, hash and server values stay private.
  private badPhotoUploadFields(payload: unknown): never {
    const value =
      payload && typeof payload === 'object'
        ? (payload as Record<string, unknown>)
        : {};
    console.warn(
      '[vk-group] photo upload returned invalid fields:',
      payload && typeof payload === 'object'
        ? Object.entries(value)
            .map(([key, field]) =>
              key === 'photo' && field === '[]'
                ? 'photo:empty-list'
                : typeof field === 'string'
                ? `${key}:string(${field.length})`
                : `${key}:${typeof field}`
            )
            .join(',')
        : typeof payload
    );
    const code =
      typeof value.error === 'string' && /^[A-Z0-9_]{1,64}$/.test(value.error)
        ? value.error
        : undefined;
    this.badGroupResponse(
      code
        ? `${PHOTO_UPLOAD_INVALID_FIELDS} (${code})`
        : PHOTO_UPLOAD_INVALID_FIELDS
    );
  }

  private async uploadPhotoToServer(
    positiveGroupId: string,
    accessToken: string,
    media: NonNullable<PostDetails['media']>[number]
  ): Promise<{ photo: string; server: string; hash: string }> {
    let uploadPayload: unknown;
    let sourceOpened = false;
    try {
      const pathTail = media.path.split('/').at(-1) || 'photo';
      const filename = pathTail.split(/[?#]/)[0] || 'photo';
      uploadPayload = await withMediaSourceStream(
        media.path,
        {},
        async ({ stream, size }) => {
          sourceOpened = true;
          const uploadServer = await this.callPhotoVk<unknown>(
            'photos.getWallUploadServer',
            accessToken,
            { group_id: positiveGroupId }
          );
          if (!uploadServer || typeof uploadServer !== 'object') {
            this.badGroupResponse(
              'VK photos.getWallUploadServer returned an invalid response'
            );
          }
          const uploadUrl = this.parseHttpsUploadUrl(
            (uploadServer as Record<string, unknown>).upload_url
          );
          const formData = new FormDataNew();
          formData.append('photo', stream, {
            filename,
            contentType: mime.lookup(filename) || '',
            knownLength: size,
          });
          try {
            const headers = formData.getHeaders();
            if (size !== undefined) {
              headers['Content-Length'] = String(formData.getLengthSync());
            }
            return (
              await axios.post(uploadUrl, formData, {
                headers,
                maxRedirects: 0,
              })
            ).data;
          } catch {
            this.badGroupResponse(PHOTO_UPLOAD_FAILED);
          }
        }
      );
    } catch (error) {
      if (error instanceof BadBody || error instanceof RefreshToken)
        throw error;
      this.badGroupResponse(
        sourceOpened ? PHOTO_UPLOAD_FAILED : 'VK Group media download failed'
      );
    }

    return this.parsePhotoUploadFields(uploadPayload);
  }

  private async uploadPhoto(
    positiveGroupId: string,
    accessToken: string,
    media: NonNullable<PostDetails['media']>[number]
  ): Promise<{ ownerId: string; id: string }> {
    let uploaded: { photo: string; server: string; hash: string } | undefined;
    for (let attempt = 0; !uploaded; attempt++) {
      try {
        uploaded = await this.uploadPhotoToServer(
          positiveGroupId,
          accessToken,
          media
        );
      } catch (error) {
        if (
          !isTransientPhotoUploadFailure(error) ||
          attempt >= PHOTO_UPLOAD_RETRY_DELAYS_MS.length
        ) {
          throw error;
        }
        console.warn(
          `[vk-group] photo upload attempt ${attempt + 1} failed, retrying`
        );
        await timer(PHOTO_UPLOAD_RETRY_DELAYS_MS[attempt]);
      }
    }

    const saved = await this.callPhotoVk<unknown>(
      'photos.saveWallPhoto',
      accessToken,
      {
        group_id: positiveGroupId,
        photo: uploaded.photo,
        server: uploaded.server,
        hash: uploaded.hash,
      }
    );
    if (
      !Array.isArray(saved) ||
      saved.length !== 1 ||
      !saved[0] ||
      typeof saved[0] !== 'object'
    ) {
      this.badGroupResponse(
        'VK photos.saveWallPhoto returned an invalid photo response'
      );
    }

    const savedPhoto = saved[0] as Record<string, unknown>;
    const savedOwnerId = this.parseSignedId(
      savedPhoto.owner_id,
      'photos.saveWallPhoto',
      'owner ID'
    );
    return {
      ownerId: savedOwnerId,
      id: this.parsePositiveId(
        savedPhoto.id,
        'photos.saveWallPhoto',
        'photo ID'
      ),
    };
  }

  // video.save with group_id creates the entry in the community's videos;
  // the file is then streamed to the returned upload URL.
  private async uploadVideo(
    positiveGroupId: string,
    accessToken: string,
    media: NonNullable<PostDetails['media']>[number]
  ): Promise<{ ownerId: string; id: string }> {
    let videoId: string | undefined;
    let sourceOpened = false;
    try {
      const pathTail = media.path.split('/').at(-1) || 'video.mp4';
      const filename = pathTail.split(/[?#]/)[0] || 'video.mp4';
      await withMediaSourceStream(media.path, {}, async ({ stream, size }) => {
        sourceOpened = true;
        const saved = await this.callGroupVk<unknown>(
          'video.save',
          accessToken,
          { group_id: positiveGroupId, wallpost: '0' }
        );
        if (!saved || typeof saved !== 'object') {
          this.badGroupResponse('VK video.save returned an invalid response');
        }
        const savedVideo = saved as Record<string, unknown>;
        const uploadUrl = this.parseHttpsUploadUrl(
          savedVideo.upload_url,
          'video.save'
        );
        videoId = this.parsePositiveId(
          savedVideo.video_id,
          'video.save',
          'video ID'
        );
        const formData = new FormDataNew();
        formData.append('video_file', stream, {
          filename,
          contentType: mime.lookup(filename) || 'video/mp4',
          knownLength: size,
        });
        let uploadPayload: unknown;
        try {
          const headers = formData.getHeaders();
          if (size !== undefined) {
            headers['Content-Length'] = String(formData.getLengthSync());
          }
          uploadPayload = (
            await axios.post(uploadUrl, formData, {
              headers,
              maxRedirects: 0,
              maxBodyLength: Infinity,
              maxContentLength: Infinity,
            })
          ).data;
        } catch {
          this.badGroupResponse(VK_GROUP_VIDEO_UPLOAD_FAILED);
        }
        if (
          uploadPayload &&
          typeof uploadPayload === 'object' &&
          'error' in uploadPayload
        ) {
          this.badGroupResponse(VK_GROUP_VIDEO_UPLOAD_FAILED);
        }
      });
    } catch (error) {
      if (error instanceof BadBody || error instanceof RefreshToken)
        throw error;
      this.badGroupResponse(
        sourceOpened
          ? VK_GROUP_VIDEO_UPLOAD_FAILED
          : 'VK Group media download failed'
      );
    }

    return { ownerId: `-${positiveGroupId}`, id: videoId! };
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
      id: `vk-group-oauth:${user.userId}`,
      name: user.name,
      accessToken: user.accessToken,
      refreshToken: user.refreshToken,
      expiresIn: user.expiresIn,
      picture: user.picture,
      username: user.username,
    };
  }

  // A reconnect skips the community selection step: the stored internal ID is
  // the signed wall owner ID (-<group id>), so it is revalidated as the
  // selection the administrator made originally.
  async reConnect(
    id: string,
    requiredId: string,
    accessToken: string
  ): Promise<Omit<AuthTokenDetails, 'refreshToken' | 'expiresIn'>> {
    const information = await this.fetchPageInformation(accessToken, {
      page: requiredId.replace(/^-/, ''),
    });

    return {
      id: information.id,
      name: information.name,
      accessToken: information.access_token,
      picture: information.picture,
      username: information.username,
    };
  }

  async pages(accessToken: string): Promise<VkManagedCommunity[]> {
    const response = await this.callGroupVk<unknown>(
      'groups.get',
      accessToken,
      {
        filter: 'admin',
        extended: '1',
        fields: 'photo_200,screen_name',
      }
    );
    if (!response || typeof response !== 'object') {
      this.badGroupResponse('VK groups.get returned invalid communities');
    }

    const items = (response as { items?: unknown }).items;
    if (!Array.isArray(items)) {
      this.badGroupResponse('VK groups.get returned invalid communities');
    }

    return items.map((item) => {
      if (!item || typeof item !== 'object') {
        this.badGroupResponse('VK groups.get returned invalid community');
      }
      const group = item as Record<string, unknown>;
      const id = this.parsePositiveId(group.id, 'groups.get', 'community ID');
      if (typeof group.name !== 'string' || !group.name) {
        this.badGroupResponse('VK groups.get returned invalid community name');
      }
      return {
        id,
        page: id,
        username:
          typeof group.screen_name === 'string' ? group.screen_name : '',
        name: group.name,
        picture: typeof group.photo_200 === 'string' ? group.photo_200 : '',
      };
    });
  }

  async fetchPageInformation(
    accessToken: string,
    data: { page: string }
  ): Promise<FetchPageInformationResult> {
    if (typeof data?.page !== 'string' || !/^[1-9]\d*$/.test(data.page)) {
      this.badGroupResponse(VK_GROUP_SELECTED_COMMUNITY_NOT_MANAGED);
    }

    const group = (await this.pages(accessToken)).find(
      ({ id }) => id === data.page
    );
    if (!group) {
      this.badGroupResponse(VK_GROUP_SELECTED_COMMUNITY_NOT_MANAGED);
    }

    const uploadServer = await this.callPhotoVk<unknown>(
      'photos.getWallUploadServer',
      accessToken,
      { group_id: group.id }
    );
    if (!uploadServer || typeof uploadServer !== 'object') {
      this.badGroupResponse(
        'VK photos.getWallUploadServer returned an invalid response'
      );
    }
    this.parseHttpsUploadUrl(
      (uploadServer as Record<string, unknown>).upload_url
    );

    return {
      id: `-${group.id}`,
      name: group.name,
      access_token: accessToken,
      picture: group.picture,
      username: group.username,
    };
  }

  async post(
    userId: string,
    accessToken: string,
    postDetails: PostDetails[]
  ): Promise<PostResponse[]> {
    const [firstPost, ...comments] = postDetails;
    const mainMedia = firstPost?.media || [];
    if (comments.some((comment) => (comment.media || []).length > 0)) {
      this.badGroupResponse(COMMENT_MEDIA);
    }
    if (
      mainMedia.some(
        (item) =>
          (item.type !== 'image' && item.type !== 'video') ||
          isUnsupportedMedia(item)
      )
    ) {
      this.badGroupResponse(UNSUPPORTED_MEDIA);
    }
    if (mainMedia.length > 10) {
      this.badGroupResponse(TOO_MANY_MEDIA);
    }

    const ownerId = this.parseSignedId(userId, 'wall.post', 'owner ID');
    if (!ownerId.startsWith('-')) {
      this.badGroupResponse('VK wall.post returned invalid community owner ID');
    }
    const positiveGroupId = this.parsePositiveId(
      ownerId.slice(1),
      'wall.post',
      'community ID'
    );
    const attachments: string[] = [];
    for (const media of mainMedia) {
      if (media.type === 'video') {
        const video = await this.uploadVideo(
          positiveGroupId,
          accessToken,
          media
        );
        attachments.push(`video${video.ownerId}_${video.id}`);
        continue;
      }
      const photo = await this.uploadPhoto(positiveGroupId, accessToken, media);
      attachments.push(`photo${photo.ownerId}_${photo.id}`);
    }

    let wallPostPayload: unknown;
    try {
      wallPostPayload = await this.callVk('wall.post', accessToken, {
        owner_id: ownerId,
        from_group: '1',
        message: firstPost.message,
        ...(attachments.length ? { attachments: attachments.join(',') } : {}),
      });
    } catch {
      this.badGroupResponse('VK wall.post request failed');
    }
    const wallPostResult = this.unwrapGroupResponse<{
      post_id?: unknown;
    }>(wallPostPayload, 'wall.post');
    const publishedPostId = this.parsePositiveId(
      wallPostResult.post_id,
      'wall.post',
      'post ID'
    );

    return [
      {
        id: firstPost.id,
        postId: publishedPostId,
        releaseURL: `https://vk.com/wall${ownerId}_${publishedPostId}`,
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
    const wallCommentResult = await this.callGroupVk<{
      comment_id?: unknown;
    }>('wall.createComment', accessToken, {
      owner_id: userId,
      from_group: String(Math.abs(Number(userId))),
      message: commentPost.message,
      post_id: postId,
    });

    const publishedCommentId = this.parsePositiveId(
      wallCommentResult.comment_id,
      'wall.createComment',
      'comment ID'
    );

    return [
      {
        id: commentPost.id,
        postId: publishedCommentId,
        releaseURL: `https://vk.com/wall${userId}_${postId}`,
        status: 'completed',
      },
    ];
  }

  // `id` is the signed wall owner ID (-<group id>) stored at selection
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
      const groupId = id.replace(/^-/, '');
      const [groups, stats, posts] = await Promise.all([
        this.callGroupVk<unknown>('groups.getById', accessToken, {
          group_id: groupId,
          fields: 'members_count',
        }),
        // Tokens granted before the `stats` scope was requested can't read
        // community statistics; the wall-based series still work for them
        this.callGroupVk<unknown>('stats.get', accessToken, {
          group_id: groupId,
          interval: 'day',
          intervals_count: String(date),
        }).catch((err) => {
          if (err instanceof RefreshToken) throw err;
          return undefined;
        }),
        collectVkWallPosts(
          (offset) =>
            this.callGroupVk<unknown>('wall.get', accessToken, {
              owner_id: id,
              count: '100',
              offset: String(offset),
            }),
          since
        ),
      ]);
      // groups.getById answers with `{ groups }` (older versions: a bare array)
      const list = Array.isArray(groups)
        ? groups
        : (groups as { groups?: unknown } | undefined)?.groups;
      const members = Number(
        (Array.isArray(list) ? list[0] : undefined)?.members_count
      );

      return [
        ...vkWallAnalytics(
          posts,
          date,
          Number.isFinite(members)
            ? { label: 'Subscribers', total: members }
            : undefined
        ),
        ...vkGroupStatsAnalytics(stats, date),
      ];
    } catch (err) {
      if (err instanceof RefreshToken) throw err;
      console.error(
        'Error fetching VK Group analytics:',
        (err as Error)?.message || err
      );
      // Throw so checkAnalytics doesn't cache the empty result for an hour.
      throw err;
    }
  }

  // post() stores the bare wall post ID; the owner is the community wall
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
        await this.callGroupVk<unknown>('wall.getById', accessToken, { posts })
      );
      return vkPostAnalytics(post);
    } catch (err) {
      if (err instanceof RefreshToken) throw err;
      console.error(
        'Error fetching VK Group post analytics:',
        (err as Error)?.message || err
      );
      return [];
    }
  }
}
