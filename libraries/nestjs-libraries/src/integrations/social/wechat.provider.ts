import {
  AuthTokenDetails,
  PendingCheckResponse,
  PostDetails,
  PostResponse,
  SocialProvider,
} from '@gitroom/nestjs-libraries/integrations/social/social.integrations.interface';
import {
  BadBody,
  Disconnect,
  SocialAbstract,
  ValidityMedia,
} from '@gitroom/nestjs-libraries/integrations/social.abstract';
import {
  KeyValueStore,
  redisKeyValueStore,
} from '@gitroom/nestjs-libraries/integrations/social/telegram.kv.store';
import { WechatDto } from '@gitroom/nestjs-libraries/dtos/posts/providers-settings/wechat.dto';
import { getSsrfSafeDispatcher } from '@gitroom/nestjs-libraries/dtos/webhooks/ssrf.safe.dispatcher';
import { Rules } from '@gitroom/nestjs-libraries/chat/rules.description.decorator';
import { makeSecureId } from '@gitroom/nestjs-libraries/services/make.secure.id';
import { hasExtension } from '@gitroom/helpers/utils/has.extension';
import {
  SAFE_REMOTE_IMAGE_FETCH_BODY_TIMEOUT_MS,
  SAFE_REMOTE_IMAGE_FETCH_MAX_BYTES,
} from '@gitroom/helpers/utils/ssrf.safe.fetch';
import { isAllowedUploadPath } from '@gitroom/helpers/utils/valid.url.path';
import { timer } from '@gitroom/helpers/utils/timer';
import { Integration } from '@prisma/client';
import { createHash } from 'crypto';
import dayjs from 'dayjs';
import { parseFragment, serialize } from 'parse5';
import sharp from 'sharp';

const WECHAT_API = 'https://api.weixin.qq.com/cgi-bin';
const REQUEST_TIMEOUT_MS = 30_000;
const UPLOAD_TIMEOUT_MS = 60_000;
// media/uploadimg accepts only jpg/png below 1 MB
const MAX_IMAGE_BYTES = 1024 * 1024 - 1;
const IMAGE_WIDTHS = [1920, 1280, 800, 480];
// Ours, not a WeChat limit: every picture is downloaded and uploaded in turn
// inside one activity
const MAX_ARTICLE_IMAGES = 50;
const ARTICLE_TAGS = [
  'ul',
  'ol',
  'li',
  'h1',
  'h2',
  'h3',
  'p',
  'br',
  'strong',
  'em',
  'i',
  's',
  'strike',
  'del',
  'u',
  'a',
  'img',
];

type WechatCredentials = { appId: string; appSecret: string; name: string };

type WechatResponse = {
  errcode?: number;
  errmsg?: string;
  [key: string]: any;
};

// Travels through the workflow history between postPending, checkPostStatus
// and finalizePost. `armedAt` is set by checkPostStatus BEFORE finalizePost
// submits the draft (the workflow commits it first), so an interrupted submit
// is looked up by the next checks and never sent twice.
type WechatPendingData = {
  mediaId: string;
  title: string;
  armedAt?: number;
  publishId?: string;
  checks: number;
};

const CREDENTIAL_ERRORS = [40001, 40013, 40125];
const EXPIRED_TOKEN_ERRORS = [40001, 40014, 42001];

const ERROR_MESSAGES: Record<number, string> = {
  [-1]: 'WeChat временно недоступен. Повторите попытку позже',
  // also the answer to a revoked access token, when the keys are fine
  40001:
    'WeChat не принял ключи или токен доступа. Повторите попытку, а если ошибка останется — проверьте AppID и AppSecret аккаунта',
  40005: 'WeChat не принял формат картинки',
  40007: 'WeChat не нашёл загруженную обложку или черновик',
  40009: 'WeChat не принял картинку: слишком большой размер',
  40013: 'WeChat не нашёл аккаунт с таким AppID',
  40014: 'WeChat не принял токен доступа. Повторите попытку',
  40125: 'WeChat не принял AppSecret: проверьте его или создайте новый',
  40243:
    'AppSecret заморожен. Разморозьте его в кабинете разработчика WeChat, изменение вступает в силу примерно через 10 минут',
  42001: 'Токен доступа WeChat устарел. Повторите попытку',
  44004: 'WeChat не принимает статью без текста',
  45001: 'WeChat не принял картинку: слишком большой размер',
  45002: 'Статья слишком длинная: WeChat принимает меньше 20 000 знаков',
  45003: 'Заголовок статьи слишком длинный для WeChat',
  45004: 'Краткое описание слишком длинное для WeChat',
  45009:
    'Исчерпан дневной лимит обращений к WeChat для этого аккаунта. Повторите завтра',
  45011: 'Слишком частые обращения к WeChat. Повторите через минуту',
  45166: 'WeChat не принял содержимое статьи',
  48001:
    'У аккаунта WeChat нет прав на публикацию через API. Они есть только у аккаунтов организаций, прошедших верификацию (微信认证)',
  48004:
    'WeChat заблокировал доступ к API за нарушения. Подробности — в кабинете mp.weixin.qq.com',
  50002: 'WeChat ограничил этот аккаунт',
  50004: 'WeChat запретил этому аккаунту доступ к API',
  50007: 'Аккаунт WeChat заморожен',
  53503: 'Черновик не прошёл проверку WeChat перед публикацией',
  53504:
    'WeChat требует опубликовать этот черновик вручную в кабинете mp.weixin.qq.com',
  53505:
    'WeChat требует сначала вручную сохранить черновик в кабинете mp.weixin.qq.com',
  87014: 'WeChat нашёл в статье недопустимое содержимое',
  89503:
    'WeChat ждёт подтверждения: администратор аккаунта должен разрешить обращение с нашего IP-адреса, запрос пришёл в WeChat',
  89506:
    'Администратор аккаунта отклонил обращение с нашего IP-адреса. Повторить можно через 24 часа',
  89507:
    'Администратор аккаунта отклонил обращение с нашего IP-адреса. Повторить можно через час',
};

// publish_status of freepublish/get: 0 published, 1 in progress
const PUBLISH_FAILURES: Record<number, string> = {
  2: 'WeChat не опубликовал статью: она не прошла проверку оригинальности',
  3: 'WeChat не смог опубликовать статью. Проверьте черновик в кабинете mp.weixin.qq.com',
  4: 'WeChat не опубликовал статью: она не прошла модерацию',
  5: 'Статья была опубликована, но затем удалена в кабинете WeChat',
  6: 'Статья была опубликована, но затем заблокирована WeChat',
};

export const wechatErrorMessage = ({ errcode, errmsg }: WechatResponse) => {
  if (errcode === 40164 || errcode === 61004) {
    const ip = /\b\d{1,3}(?:\.\d{1,3}){3}\b/.exec(errmsg || '')?.[0];
    return `IP-адрес сервера${
      ip ? ` ${ip}` : ''
    } не внесён в белый список аккаунта WeChat. Добавьте его в кабинете разработчика (раздел «IP 白名单») и повторите`;
  }

  if (!errcode) {
    return 'WeChat прислал неожиданный ответ. Повторите попытку позже';
  }

  return (
    ERROR_MESSAGES[errcode] ||
    `WeChat вернул ошибку ${errcode}${errmsg ? `: ${errmsg}` : ''}`
  );
};

@Rules(
  'WeChat publishes the content as an article: title is required, pictures go inside the content as <img src="..."> where they should appear (the src must be a picture from the media library, upload it with uploadFromUrlTool first), attached pictures are added after the text, videos are not supported. The cover is the main_image setting, or the first attached picture'
)
export class WechatProvider extends SocialAbstract implements SocialProvider {
  constructor(private readonly tokenStore: KeyValueStore = redisKeyValueStore) {
    super();
  }

  override maxConcurrentJob = 3;
  identifier = 'wechat';
  name = 'WeChat';
  isBetweenSteps = false;
  explicitEnableOnly = true;
  showConnectionErrors = true;
  editor = 'html' as const;
  scopes = [] as string[];
  dto = WechatDto;
  customFieldsInstructions = {
    title: 'Connect your WeChat Official Account',
    items: [
      'You need a verified organization account (公众号 or 服务号). Personal and unverified accounts cannot publish through the API since July 2025.',
      'Sign in to the WeChat developer platform (developers.weixin.qq.com/platform) as the account administrator, open “我的业务” and choose the account.',
      'Copy the AppID, then enable the AppSecret under “开发密钥” and save it: WeChat does not show it again.',
      'Add the IP address of this server to “IP 白名单” (IP whitelist) in the same place. If you do not know the address, connect the channel: the error message will show it when WeChat reports it.',
      'Enter a channel name, the AppID and the AppSecret below.',
    ],
    note: 'Articles are published on the account without a push message to subscribers.',
    warning:
      'The AppSecret gives full API access to the account. If you reset it, reconnect the channel with the new one.',
  };

  maxLength() {
    return 19_999;
  }

  inlineImages() {
    return true;
  }

  async customFields() {
    return [
      {
        key: 'name',
        label: 'Channel name',
        translationKey: 'label_wechat_channel_name',
        validation: `/\\S/`,
        type: 'text' as const,
      },
      {
        key: 'appId',
        label: 'AppID',
        translationKey: 'label_wechat_app_id',
        validation: `/\\S/`,
        type: 'text' as const,
      },
      {
        key: 'appSecret',
        label: 'AppSecret',
        translationKey: 'label_wechat_app_secret',
        validation: `/\\S/`,
        type: 'password' as const,
      },
    ];
  }

  async generateAuthUrl() {
    const state = makeSecureId(6);
    return {
      url: state,
      codeVerifier: makeSecureId(10),
      state,
    };
  }

  // The channel keeps the AppID and AppSecret, access tokens are taken from
  // them on demand (see getToken).
  async refreshToken(refreshToken: string): Promise<AuthTokenDetails> {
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

  override async checkValidity(
    posts: Array<ValidityMedia[]>,
    settings: WechatDto
  ): Promise<string | true> {
    const [media = []] = posts;
    if (media.some((item) => this.isVideo(item))) {
      return 'WeChat: в статью можно добавить только картинки, видео не поддерживается';
    }
    if (!settings?.main_image?.path && !media.length) {
      return 'WeChat: добавьте обложку статьи в настройках или прикрепите картинку к посту';
    }
    return true;
  }

  async authenticate(params: {
    code: string;
    codeVerifier: string;
    refresh?: string;
  }) {
    const credentials = this.credentials(params.code);

    let access: WechatResponse;
    try {
      // Reading the published list needs the same permission as publishing, so
      // an account without it is told now and not at the time of the post.
      access = await this.request(credentials, 'freepublish/batchget', {
        offset: 0,
        count: 1,
        no_content: 1,
      });
    } catch (err: any) {
      if (err instanceof BadBody || err instanceof Disconnect) {
        return err.message;
      }
      return 'Не удалось связаться с WeChat. Повторите попытку позже';
    }

    if (access.errcode) {
      return wechatErrorMessage(access);
    }

    return {
      refreshToken: '',
      expiresIn: dayjs().add(100, 'years').unix() - dayjs().unix(),
      accessToken: Buffer.from(JSON.stringify(credentials)).toString('base64'),
      id: credentials.appId,
      name: credentials.name,
      picture: '',
      username: credentials.appId,
    };
  }

  private credentials(token: string): WechatCredentials {
    const body = JSON.parse(Buffer.from(token, 'base64').toString());
    return {
      appId: String(body.appId || '').trim(),
      appSecret: String(body.appSecret || '').trim(),
      name: String(body.name || '').trim(),
    };
  }

  private tokenKey({ appId, appSecret }: WechatCredentials) {
    const hash = createHash('sha256').update(appSecret).digest('hex');
    return `wechat:token:${appId}:${hash.slice(0, 16)}`;
  }

  // stable_token returns the same token until it expires, so another system
  // working with the same account does not lose its token because of us. Not
  // this.fetch: a failure there keeps the request body, which holds the secret.
  private async getToken(credentials: WechatCredentials): Promise<string> {
    const key = this.tokenKey(credentials);
    const cached = await this.tokenStore.get(key);
    if (cached) {
      return cached;
    }

    const response = await fetch(`${WECHAT_API}/stable_token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        grant_type: 'client_credential',
        appid: credentials.appId,
        secret: credentials.appSecret,
      }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      // @ts-ignore - undici-only option
      dispatcher: getSsrfSafeDispatcher(),
    });
    if (!response.ok) {
      throw new Error(`WeChat token request failed: HTTP ${response.status}`);
    }

    const data: WechatResponse = await response.json();
    if (!data.access_token) {
      // The keys will not start working on their own: ask to reconnect
      if (CREDENTIAL_ERRORS.includes(data.errcode!)) {
        throw new Disconnect(
          this.identifier,
          JSON.stringify(data),
          '{}',
          wechatErrorMessage(data)
        );
      }
      throw this.toError(data);
    }

    // WeChat issues the next token 5 minutes before the old one expires
    const ttl = Number(data.expires_in) - 300;
    if (ttl > 0) {
      await this.tokenStore.set(key, data.access_token, 'EX', ttl);
    }
    return data.access_token;
  }

  private toError(data: WechatResponse) {
    return new BadBody(
      this.identifier,
      JSON.stringify({ errcode: data.errcode, errmsg: data.errmsg }),
      '{}',
      wechatErrorMessage(data)
    );
  }

  // WeChat answers errors with HTTP 200 and an errcode: the caller decides
  // what the code means. An expired token is a refusal, so the call is safe to
  // repeat with a new one.
  private async request(
    credentials: WechatCredentials,
    path: string,
    body: Record<string, unknown> | (() => FormData),
    { retry = true, tokenRenewed = false } = {}
  ): Promise<WechatResponse> {
    const token = await this.getToken(credentials);
    const url = `${WECHAT_API}/${path}${
      path.includes('?') ? '&' : '?'
    }access_token=${encodeURIComponent(token)}`;

    const isUpload = typeof body === 'function';
    const data: WechatResponse = await (
      await this.fetch(
        url,
        {
          method: 'POST',
          // A getter: this.fetch copies the options on every attempt, so each
          // one gets its own timer instead of the rest of the first one
          get signal() {
            return AbortSignal.timeout(
              isUpload ? UPLOAD_TIMEOUT_MS : REQUEST_TIMEOUT_MS
            );
          },
          ...(typeof body === 'function'
            ? { body: body() }
            : {
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(body),
              }),
        },
        this.identifier,
        // above 2 this.fetch does not repeat the call after an HTTP error
        retry ? 0 : 3
      )
    ).json();

    if (!tokenRenewed && EXPIRED_TOKEN_ERRORS.includes(data.errcode!)) {
      await this.tokenStore.del(this.tokenKey(credentials));
      return this.request(credentials, path, body, {
        retry,
        tokenRenewed: true,
      });
    }

    return data;
  }

  private isVideo({ path, type }: ValidityMedia) {
    return type === 'video' || hasExtension(path, 'mp4');
  }

  // jpg/png below 1 MB goes as is, everything else becomes a smaller JPEG
  private async prepareImage(path: string) {
    let source: Buffer;
    try {
      source = await this.readOrFetch(path, {
        maxBytes: SAFE_REMOTE_IMAGE_FETCH_MAX_BYTES,
        bodyTimeoutMs: SAFE_REMOTE_IMAGE_FETCH_BODY_TIMEOUT_MS,
      });
    } catch (err) {
      if (err instanceof BadBody) {
        throw new BadBody(
          this.identifier,
          JSON.stringify(err.details || {}),
          '{}',
          'Не удалось прочитать картинку для WeChat. Проверьте, что файл доступен и не больше 10 МБ'
        );
      }
      throw err;
    }

    try {
      const { format } = await sharp(source).metadata();
      if (
        (format === 'jpeg' || format === 'png') &&
        source.length <= MAX_IMAGE_BYTES
      ) {
        return { buffer: source, type: format };
      }

      for (const width of IMAGE_WIDTHS) {
        const buffer = await sharp(source)
          .rotate()
          .resize({ width, withoutEnlargement: true })
          .flatten({ background: '#ffffff' })
          .jpeg({ quality: 85 })
          .toBuffer();
        if (buffer.length <= MAX_IMAGE_BYTES) {
          return { buffer, type: 'jpeg' as const };
        }
      }
    } catch (err) {
      /**empty - reported below**/
    }

    throw new BadBody(
      this.identifier,
      '{}',
      '{}',
      'Не удалось подготовить картинку для WeChat. Замените её на JPG или PNG'
    );
  }

  private async uploadImage(
    credentials: WechatCredentials,
    endpoint: string,
    path: string
  ) {
    const { buffer, type } = await this.prepareImage(path);
    const data = await this.request(credentials, endpoint, () => {
      const form = new FormData();
      form.append(
        'media',
        new Blob([buffer as any], { type: `image/${type}` }),
        type === 'png' ? 'image.png' : 'image.jpg'
      );
      return form;
    });
    if (data.errcode) {
      throw this.toError(data);
    }
    return data;
  }

  // WeChat drops external pictures from an article, so every picture is
  // uploaded first and its address replaced. Links work only to WeChat
  // articles: the address of any other link is written next to its text.
  private async buildContent(
    credentials: WechatCredentials,
    post: PostDetails<WechatDto>
  ) {
    const uploaded = new Map<string, string>();
    const upload = async (path: string) => {
      if (!uploaded.has(path)) {
        const { url } = await this.uploadImage(
          credentials,
          'media/uploadimg',
          path
        );
        uploaded.set(path, url);
      }
      return uploaded.get(path)!;
    };

    const isBlank = (node: any): boolean =>
      node.nodeName === '#text'
        ? !node.value.trim()
        : node.nodeName !== 'img' &&
          node.nodeName !== 'br' &&
          (node.childNodes || []).every(isBlank);
    const textOf = (node: any): string =>
      node.value ?? (node.childNodes || []).map(textOf).join('');
    const attribute = (node: any, name: string): string =>
      (node.attrs || []).find((a: any) => a.name === name)?.value || '';

    const isOwnImage = (src: string) =>
      /^https?:\/\//i.test(src) && isAllowedUploadPath(src);
    const imagesOf = (node: any): string[] =>
      node.nodeName === 'img'
        ? [attribute(node, 'src')].filter(isOwnImage)
        : (node.childNodes || []).flatMap(imagesOf);

    const convert = async (node: any): Promise<any[]> => {
      if (node.nodeName === '#text') {
        return [node];
      }

      // The normalizer has already removed foreign tags and then decoded
      // &lt; and &gt;, so a tag outside the list is text typed by the author
      if (
        node.nodeName !== '#document-fragment' &&
        !ARTICLE_TAGS.includes(node.nodeName)
      ) {
        return [
          {
            nodeName: '#text',
            value: serialize({
              nodeName: '#document-fragment',
              childNodes: [node],
            } as any),
          },
        ];
      }

      if (node.nodeName === 'img') {
        const src = attribute(node, 'src');
        if (!isOwnImage(src)) {
          return [];
        }
        node.attrs = [
          { name: 'src', value: await upload(src) },
          { name: 'style', value: 'max-width:100%' },
        ];
        return [node];
      }

      const children: any[] = [];
      for (const child of node.childNodes || []) {
        children.push(...(await convert(child)));
      }
      if (node.childNodes) {
        node.childNodes = children;
      }

      if (node.nodeName === 'a') {
        const href = attribute(node, 'href');
        if (/^https?:\/\/mp\.weixin\.qq\.com\//i.test(href)) {
          node.attrs = [{ name: 'href', value: href }];
          return [node];
        }
        return !href || textOf(node).trim() === href
          ? children
          : [...children, { nodeName: '#text', value: ` (${href})` }];
      }

      // Only the attributes set here reach WeChat, plus the first number of a
      // numbered list
      if (node.attrs) {
        const start = attribute(node, 'start');
        node.attrs =
          node.nodeName === 'ol' && /^\d+$/.test(start)
            ? [{ name: 'start', value: start }]
            : [];
      }

      // WeChat has no gap between paragraphs of its own
      if (node.nodeName === 'p') {
        node.attrs = [{ name: 'style', value: 'margin:0 0 1em' }];
        if (isBlank(node)) {
          node.childNodes = parseFragment('<br>').childNodes;
        }
      }
      return [node];
    };

    const fragment: any = parseFragment(post.message || '');
    const images = new Set([
      ...imagesOf(fragment),
      ...(post.media || []).map(({ path }) => path),
    ]);
    if (images.size > MAX_ARTICLE_IMAGES) {
      throw new BadBody(
        this.identifier,
        '{}',
        '{}',
        `Слишком много картинок в статье WeChat: ${images.size}. Оставьте не больше ${MAX_ARTICLE_IMAGES}`
      );
    }
    await convert(fragment);

    let content = serialize(fragment);
    for (const { path } of post.media || []) {
      content += serialize(
        parseFragment(
          `<p style="margin:0 0 1em"><img src="${await upload(
            path
          )}" style="max-width:100%"></p>`
        )
      );
    }
    return content;
  }

  async postPending(
    id: string,
    accessToken: string,
    postDetails: PostDetails<WechatDto>[]
  ): Promise<PostResponse[]> {
    const [post] = postDetails;
    const credentials = this.credentials(accessToken);
    const { title, author, digest, main_image } = post.settings;

    const cover = main_image?.path || post.media?.[0]?.path;
    if (!cover || post.media?.some((item) => this.isVideo(item))) {
      throw new BadBody(
        this.identifier,
        '{}',
        '{}',
        (await this.checkValidity([post.media || []], post.settings)) as string
      );
    }

    const content = await this.buildContent(credentials, post);
    const { media_id: thumbMediaId } = await this.uploadImage(
      credentials,
      'material/add_material?type=image',
      cover
    );

    const draft = await this.request(credentials, 'draft/add', {
      articles: [
        {
          article_type: 'news',
          title: title.trim(),
          ...(author?.trim() ? { author: author.trim() } : {}),
          ...(digest?.trim() ? { digest: digest.trim() } : {}),
          content,
          thumb_media_id: thumbMediaId,
        },
      ],
    });
    if (draft.errcode || !draft.media_id) {
      throw this.toError(draft);
    }

    // Nothing is public yet: the draft is submitted by finalizePost
    return [
      {
        id: post.id,
        postId: '',
        releaseURL: '',
        status: 'pending',
        pendingData: {
          mediaId: draft.media_id,
          title: title.trim(),
          checks: 0,
        } as WechatPendingData,
      },
    ];
  }

  override async checkPostStatus(
    accessToken: string,
    pendingData: WechatPendingData,
    integration: Integration
  ): Promise<PendingCheckResponse> {
    if (!pendingData.armedAt) {
      return {
        status: 'ready',
        pendingData: { ...pendingData, armedAt: Date.now() },
      };
    }

    const data = { ...pendingData, checks: pendingData.checks + 1 };

    // A new account has 100 status calls a day for all its posts, while the
    // workflow checks up to 90 times per post: ask on the first checks, then
    // on every sixth (about once in two minutes).
    if (data.checks > 5 && data.checks % 6 !== 0) {
      return { status: 'pending', pendingData: data };
    }

    let result: WechatResponse;
    try {
      result = await (data.publishId
        ? this.request(this.credentials(accessToken), 'freepublish/get', {
            publish_id: data.publishId,
          })
        : this.request(this.credentials(accessToken), 'freepublish/batchget', {
            offset: 0,
            count: 10,
            no_content: 0,
          }));
    } catch (err) {
      result = { errcode: -1 };
    }

    // The article may already be public, so a failed status call never fails
    // the post: the workflow warns the user once its checks run out.
    if (result.errcode) {
      return { status: 'pending', pendingData: data };
    }

    if (!data.publishId) {
      return this.findSubmitted(result, data);
    }

    const { publish_status: status, article_id: articleId } = result;
    if (status === 0) {
      return {
        status: 'completed',
        postId: String(articleId),
        releaseURL: result.article_detail?.item?.[0]?.article_url || '',
      };
    }

    if (PUBLISH_FAILURES[status]) {
      throw new BadBody(
        this.identifier,
        JSON.stringify(result),
        '{}',
        PUBLISH_FAILURES[status]
      );
    }

    return { status: 'pending', pendingData: data };
  }

  // The answer to freepublish/submit was lost: the article is recognised among
  // the latest published ones by its title and time.
  private findSubmitted(
    published: WechatResponse,
    data: WechatPendingData
  ): PendingCheckResponse {
    const found = (published.item || []).find(
      (item: any) =>
        item.update_time * 1000 >= data.armedAt! - 60_000 &&
        item.content?.news_item?.[0]?.title === data.title
    );

    return found
      ? {
          status: 'completed',
          postId: String(found.article_id),
          releaseURL: found.content.news_item[0].url || '',
        }
      : { status: 'pending', pendingData: data };
  }

  override async finalizePost(
    accessToken: string,
    pendingData: WechatPendingData,
    integration: Integration
  ): Promise<PendingCheckResponse> {
    const credentials = this.credentials(accessToken);
    // Taken before submitting: without a token nothing was sent, so the next
    // check may submit again, and a refusal (keys, IP address) fails the post.
    try {
      await this.getToken(credentials);
    } catch (err) {
      if (err instanceof BadBody || err instanceof Disconnect) {
        throw err;
      }
      return {
        status: 'pending',
        pendingData: { ...pendingData, armedAt: undefined },
      };
    }

    let submit: WechatResponse;
    try {
      submit = await this.request(
        credentials,
        'freepublish/submit',
        { media_id: pendingData.mediaId },
        { retry: false }
      );
    } catch (err) {
      return { status: 'pending', pendingData };
    }

    if (submit.errcode) {
      throw this.toError(submit);
    }

    // Accepted without a number to ask about: look the article up instead
    if (!submit.publish_id) {
      return { status: 'pending', pendingData };
    }

    return {
      status: 'pending',
      pendingData: { ...pendingData, publishId: String(submit.publish_id) },
    };
  }

  // Old blocking behavior for workflow versions before v1.0.6, which do not
  // know how to resolve a `pending` response.
  async post(
    id: string,
    accessToken: string,
    postDetails: PostDetails<WechatDto>[],
    integration: Integration
  ): Promise<PostResponse[]> {
    const [response] = await this.postPending(id, accessToken, postDetails);
    let pendingData = response.pendingData;
    const started = Date.now();

    // below the 10-minute activity timeout of those workflows
    while (Date.now() - started < 7 * 60 * 1000) {
      let check = await this.checkPostStatus(
        accessToken,
        pendingData,
        integration
      );
      if (check.status === 'ready') {
        check = await this.finalizePost(
          accessToken,
          check.pendingData,
          integration
        );
      }
      if (check.status === 'completed') {
        return [
          {
            id: response.id,
            postId: check.postId,
            releaseURL: check.releaseURL,
            status: 'completed',
          },
        ];
      }
      pendingData = check.pendingData;
      await timer(20_000);
    }

    throw new BadBody(
      this.identifier,
      JSON.stringify(pendingData),
      '{}',
      'WeChat не подтвердил публикацию вовремя. Проверьте аккаунт, прежде чем публиковать статью ещё раз'
    );
  }
}
