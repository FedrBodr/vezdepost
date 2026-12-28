import 'reflect-metadata';
import { validate } from 'class-validator';
import { plainToInstance } from 'class-transformer';
import sharp from 'sharp';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ readMedia: vi.fn() }));

vi.mock('@gitroom/helpers/utils/media.source', async (original) => ({
  ...(await original<object>()),
  readMediaSourceBuffer: mocks.readMedia,
}));
vi.mock('@gitroom/helpers/utils/timer', () => ({
  timer: vi.fn().mockResolvedValue(undefined),
}));

import { BadBody, Disconnect } from '../social.abstract';
import { WechatDto } from '../../dtos/posts/providers-settings/wechat.dto';
import { MemoryKeyValueStore } from './telegram.kv.store';
import { WechatProvider } from './wechat.provider';

const SECRET = 'super-secret';
const TOKEN = Buffer.from(
  JSON.stringify({ appId: ' wx123 ', appSecret: SECRET, name: 'Канал' })
).toString('base64');
const UPLOADS = 'https://cdn.test/uploads';
const integration = {} as any;

type Handler = (url: URL, init: RequestInit) => unknown;

const reply = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status });

// Answers per API path; a list is consumed call by call, its last item stays
const api = (routes: Record<string, unknown | unknown[] | Handler>) => {
  const calls: { path: string; url: URL; init: RequestInit }[] = [];
  const all: typeof routes = {
    stable_token: { access_token: 'token-1', expires_in: 7200 },
    'media/uploadimg': { url: 'http://mmbiz.qpic.cn/pic', errcode: 0 },
    'material/add_material': { media_id: 'thumb-1', url: '' },
    'draft/add': { media_id: 'draft-1' },
    ...routes,
  };
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string, init: RequestInit) => {
      const url = new URL(input);
      const path = url.pathname.replace('/cgi-bin/', '');
      calls.push({ path, url, init });
      let answer = all[path];
      if (Array.isArray(answer)) {
        answer = answer.length > 1 ? answer.shift() : answer[0];
      }
      if (typeof answer === 'function') {
        answer = await answer(url, init);
      }
      if (answer instanceof Error) {
        throw answer;
      }
      return answer instanceof Response ? answer : reply(answer);
    })
  );
  return {
    calls,
    paths: () => calls.map(({ path }) => path),
    body: (path: string) =>
      JSON.parse(calls.find((c) => c.path === path)!.init.body as string),
  };
};

const post = (overrides: Record<string, unknown> = {}) =>
  [
    {
      id: 'post-1',
      message: '<p>Текст</p>',
      media: [{ type: 'image', path: `${UPLOADS}/a.png` }],
      settings: { title: 'Заголовок' },
      ...overrides,
    },
  ] as any;

let png: Buffer;
let store: MemoryKeyValueStore;
let provider: WechatProvider;

beforeEach(async () => {
  vi.stubEnv('RESTRICT_UPLOAD_DOMAINS', 'cdn.test');
  png = await sharp({
    create: { width: 8, height: 8, channels: 3, background: '#0a0' },
  })
    .png()
    .toBuffer();
  mocks.readMedia.mockReset().mockResolvedValue(png);
  store = new MemoryKeyValueStore();
  provider = new WechatProvider(store);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

describe('WechatProvider connection', () => {
  it('connects with the keys and checks the publishing permission', async () => {
    const { body, calls } = api({ 'freepublish/batchget': { total_count: 0 } });

    const result = await provider.authenticate({
      code: TOKEN,
      codeVerifier: 'none',
    });

    expect(body('stable_token')).toEqual({
      grant_type: 'client_credential',
      appid: 'wx123',
      secret: SECRET,
    });
    expect(calls[1].url.searchParams.get('access_token')).toBe('token-1');
    expect(result).toMatchObject({
      id: 'wx123',
      name: 'Канал',
      username: 'wx123',
    });
  });

  it('names the server IP when it is not in the whitelist (40164)', async () => {
    api({
      stable_token: {
        errcode: 40164,
        errmsg: 'invalid ip 203.0.113.7, not in whitelist',
      },
    });

    const result = await provider.authenticate({
      code: TOKEN,
      codeVerifier: 'none',
    });

    expect(result).toContain('203.0.113.7');
    expect(result).toContain('белый список');
  });

  it.each([
    [{ stable_token: { errcode: 40125, errmsg: 'invalid' } }, 'AppSecret'],
    [{ 'freepublish/batchget': { errcode: 48001 } }, 'нет прав на публикацию'],
    [{ stable_token: new Error('ECONNRESET') }, 'Не удалось связаться'],
  ])('explains a refused connection %#', async (routes, message) => {
    api(routes);
    expect(
      await provider.authenticate({ code: TOKEN, codeVerifier: 'none' })
    ).toContain(message);
  });
});

describe('WechatProvider access token', () => {
  it('is requested once and kept until shortly before it expires', async () => {
    const set = vi.spyOn(store, 'set');
    const { paths } = api({});
    await provider.postPending('wx123', TOKEN, post());
    await provider.postPending('wx123', TOKEN, post());

    expect(paths().filter((path) => path === 'stable_token')).toHaveLength(1);
    expect(set).toHaveBeenCalledExactlyOnceWith(
      expect.stringMatching(/^wechat:token:wx123:/),
      'token-1',
      'EX',
      6900
    );
    expect(set.mock.calls[0][0]).not.toContain(SECRET);
  });

  it('is renewed once when WeChat calls it expired', async () => {
    const { calls } = api({
      stable_token: [
        { access_token: 'token-1', expires_in: 7200 },
        { access_token: 'token-2', expires_in: 7200 },
      ],
      'draft/add': [{ errcode: 42001 }, { media_id: 'draft-1' }],
    });
    await provider.postPending('wx123', TOKEN, post());

    expect(
      calls
        .filter(({ path }) => path === 'draft/add')
        .map(({ url }) => url.searchParams.get('access_token'))
    ).toEqual(['token-1', 'token-2']);
  });

  it('disconnects the channel when the keys are refused, without leaking them', async () => {
    api({ stable_token: { errcode: 40125, errmsg: 'invalid appsecret' } });
    const error = await provider
      .postPending('wx123', TOKEN, post())
      .catch((err) => err);

    expect(error).toBeInstanceOf(Disconnect);
    expect(JSON.stringify([error, error.details])).not.toContain(SECRET);
  });
});

describe('WechatProvider draft', () => {
  it('uploads the pictures and the cover and creates a draft without publishing', async () => {
    const { calls, paths, body } = api({
      'media/uploadimg': [
        { url: 'http://mmbiz.qpic.cn/inline' },
        { url: 'http://mmbiz.qpic.cn/attached' },
      ],
    });

    const [result] = await provider.postPending(
      'wx123',
      TOKEN,
      post({
        message:
          `<h2>Глава</h2><p>Один <strong>два</strong></p><p></p>` +
          `<img src="${UPLOADS}/inline.png"><img src="https://evil.test/x.png">` +
          `<p><a href="https://site.test/a">сайт</a>, ` +
          `<a href="https://mp.weixin.qq.com/s/1">статья</a></p>`,
        settings: {
          title: ' Заголовок ',
          author: 'Автор',
          digest: 'Кратко',
          main_image: { id: '1', path: `${UPLOADS}/cover.png` },
        },
      })
    );

    expect(paths()).toEqual([
      'stable_token',
      'media/uploadimg',
      'media/uploadimg',
      'material/add_material',
      'draft/add',
    ]);
    expect(mocks.readMedia.mock.calls.map(([path]) => path)).toEqual([
      `${UPLOADS}/inline.png`,
      `${UPLOADS}/a.png`,
      `${UPLOADS}/cover.png`,
    ]);
    const file = (calls[1].init.body as FormData).get('media') as File;
    expect([file.name, file.type, file.size]).toEqual([
      'image.png',
      'image/png',
      png.length,
    ]);
    expect(calls[3].url.searchParams.get('type')).toBe('image');

    const p = '<p style="margin:0 0 1em">';
    const img = (name: string) =>
      `<img src="http://mmbiz.qpic.cn/${name}" style="max-width:100%">`;
    expect(body('draft/add')).toEqual({
      articles: [
        {
          article_type: 'news',
          title: 'Заголовок',
          author: 'Автор',
          digest: 'Кратко',
          content:
            `<h2>Глава</h2>${p}Один <strong>два</strong></p>${p}<br></p>` +
            img('inline') +
            `${p}сайт (https://site.test/a), ` +
            `<a href="https://mp.weixin.qq.com/s/1">статья</a></p>` +
            `${p}${img('attached')}</p>`,
          thumb_media_id: 'thumb-1',
        },
      ],
    });
    expect(result).toMatchObject({
      id: 'post-1',
      status: 'pending',
      pendingData: { mediaId: 'draft-1', title: 'Заголовок' },
    });
  });

  it('turns a picture WeChat does not take into a JPEG below 1 MB', async () => {
    const noise = Buffer.alloc(1100 * 1100 * 3);
    for (let i = 0; i < noise.length; i++) {
      noise[i] = (i * 2654435761) >>> 24;
    }
    mocks.readMedia.mockResolvedValue(
      await sharp(noise, { raw: { width: 1100, height: 1100, channels: 3 } })
        .webp({ quality: 95, effort: 0 })
        .toBuffer()
    );
    const { calls } = api({});
    await provider.postPending('wx123', TOKEN, post());

    const file = (calls[1].init.body as FormData).get('media') as File;
    expect(file.type).toBe('image/jpeg');
    expect(file.size).toBeLessThan(1024 * 1024);
  });

  it.each([
    [{ 'media/uploadimg': { errcode: 40009 } }, 'слишком большой размер'],
    [{ 'draft/add': { errcode: 45003 } }, 'Заголовок статьи слишком длинный'],
    [{ 'draft/add': { errcode: 77777, errmsg: 'boom' } }, '77777: boom'],
    [
      { stable_token: { errcode: 40164, errmsg: 'invalid ip' } },
      'не внесён в белый список',
    ],
  ])('fails the post with a readable reason %#', async (routes, message) => {
    api(routes);
    const error = await provider
      .postPending('wx123', TOKEN, post())
      .catch((err) => err);
    expect(error).toBeInstanceOf(BadBody);
    expect(error.message).toContain(message);
  });
});

describe('WechatProvider publishing', () => {
  const pending = async () => {
    const [{ pendingData }] = await provider.postPending(
      'wx123',
      TOKEN,
      post()
    );
    return pendingData;
  };
  const submitted = async () => {
    const ready = await provider.checkPostStatus(
      TOKEN,
      await pending(),
      integration
    );
    expect(ready.status).toBe('ready');
    return provider.finalizePost(
      TOKEN,
      (ready as any).pendingData,
      integration
    );
  };

  it('submits the draft and completes with the address of the article', async () => {
    const { body } = api({
      'freepublish/submit': { errcode: 0, publish_id: '100000001' },
      'freepublish/get': [
        { publish_id: '100000001', publish_status: 1 },
        {
          publish_id: '100000001',
          publish_status: 0,
          article_id: 'article-1',
          article_detail: {
            count: 1,
            item: [{ idx: 1, article_url: 'https://mp.weixin.qq.com/s/new' }],
          },
        },
      ],
    });

    const sent: any = await submitted();
    expect(body('freepublish/submit')).toEqual({ media_id: 'draft-1' });
    expect(sent).toMatchObject({
      status: 'pending',
      pendingData: { publishId: '100000001' },
    });

    const wait: any = await provider.checkPostStatus(
      TOKEN,
      sent.pendingData,
      integration
    );
    expect(wait.status).toBe('pending');
    expect(
      await provider.checkPostStatus(TOKEN, wait.pendingData, integration)
    ).toEqual({
      status: 'completed',
      postId: 'article-1',
      releaseURL: 'https://mp.weixin.qq.com/s/new',
    });
  });

  it.each([
    [2, 'проверку оригинальности'],
    [3, 'не смог опубликовать'],
    [4, 'модерацию'],
  ])('fails the post on publish_status %i', async (status, message) => {
    api({
      'freepublish/submit': { errcode: 0, publish_id: 1 },
      'freepublish/get': { publish_status: status, fail_idx: [1] },
    });
    const { pendingData }: any = await submitted();
    const error = await provider
      .checkPostStatus(TOKEN, pendingData, integration)
      .catch((err) => err);
    expect(error).toBeInstanceOf(BadBody);
    expect(error.message).toContain(message);
  });

  it('fails the post when WeChat refuses to publish the account', async () => {
    api({ 'freepublish/submit': { errcode: 48001, errmsg: 'unauthorized' } });
    await expect(submitted()).rejects.toThrow('нет прав на публикацию');
  });

  it('keeps waiting when the status call fails', async () => {
    api({
      'freepublish/submit': { errcode: 0, publish_id: 1 },
      'freepublish/get': { errcode: 45009 },
    });
    const { pendingData }: any = await submitted();
    expect(
      await provider.checkPostStatus(TOKEN, pendingData, integration)
    ).toMatchObject({ status: 'pending' });
  });

  it('stays far below the daily quota of status calls over all the checks', async () => {
    const { paths } = api({
      'freepublish/submit': { errcode: 0, publish_id: 1 },
      'freepublish/get': { publish_status: 1 },
    });
    let { pendingData }: any = await submitted();
    for (let check = 0; check < 90; check++) {
      ({ pendingData } = (await provider.checkPostStatus(
        TOKEN,
        pendingData,
        integration
      )) as any);
    }
    expect(paths().filter((path) => path === 'freepublish/get')).toHaveLength(
      20
    );
  });

  it('never submits twice when the answer is lost, and finds the article', async () => {
    const { paths } = api({
      'freepublish/submit': reply({}, 500),
      'freepublish/batchget': [
        {
          item: [
            {
              article_id: 'old',
              update_time: 1000,
              content: { news_item: [{ title: 'Заголовок', url: 'old' }] },
            },
          ],
        },
        {
          item: [
            {
              article_id: 'article-1',
              update_time: Math.floor(Date.now() / 1000),
              content: {
                news_item: [
                  { title: 'Заголовок', url: 'https://mp.weixin.qq.com/s/1' },
                ],
              },
            },
          ],
        },
      ],
    });

    const lost: any = await submitted();
    const miss: any = await provider.checkPostStatus(
      TOKEN,
      lost.pendingData,
      integration
    );
    expect(miss.status).toBe('pending');
    expect(
      await provider.checkPostStatus(TOKEN, miss.pendingData, integration)
    ).toEqual({
      status: 'completed',
      postId: 'article-1',
      releaseURL: 'https://mp.weixin.qq.com/s/1',
    });
    expect(
      paths().filter((path) => path === 'freepublish/submit')
    ).toHaveLength(1);
  });

  it('may submit again when there was no token to submit with', async () => {
    const { paths } = api({});
    const ready: any = await provider.checkPostStatus(
      TOKEN,
      await pending(),
      integration
    );
    vi.spyOn(store, 'get').mockResolvedValue(null);
    api({ stable_token: new Error('ECONNRESET') });
    const result: any = await provider.finalizePost(
      TOKEN,
      ready.pendingData,
      integration
    );

    expect(paths()).not.toContain('freepublish/submit');
    expect(
      await provider.checkPostStatus(TOKEN, result.pendingData, integration)
    ).toMatchObject({ status: 'ready' });
  });

  it('publishes in one call for the old workflows', async () => {
    api({
      'freepublish/submit': { errcode: 0, publish_id: 1 },
      'freepublish/get': {
        publish_status: 0,
        article_id: 'article-1',
        article_detail: {
          item: [{ article_url: 'https://mp.weixin.qq.com/s/1' }],
        },
      },
    });
    expect(
      await provider.post('wx123', TOKEN, post(), integration)
    ).toMatchObject([{ id: 'post-1', postId: 'article-1' }]);
  });
});

describe('WechatProvider settings', () => {
  it('requires a cover or an attached picture and rejects videos', async () => {
    const settings = { title: 'Заголовок' } as WechatDto;
    const cover = { ...settings, main_image: { id: '1', path: 'a.png' } };

    expect(await provider.checkValidity([[]], settings)).toContain('обложку');
    expect(await provider.checkValidity([[]], cover)).toBe(true);
    expect(await provider.checkValidity([[{ path: 'a.png' }]], settings)).toBe(
      true
    );
    expect(
      await provider.checkValidity([[{ path: 'a.mp4' }]], cover)
    ).toContain('видео');
  });

  it.each([
    [{ title: 'я'.repeat(32), author: 'а'.repeat(16) }, []],
    [{}, ['title']],
    [{ title: '  ' }, ['title']],
    [{ title: 'я'.repeat(33) }, ['title']],
    [{ title: 'a', author: 'а'.repeat(17) }, ['author']],
    [{ title: 'a', digest: 'а'.repeat(121) }, ['digest']],
  ])('validates the settings %#', async (settings, invalid) => {
    const errors = await validate(plainToInstance(WechatDto, settings));
    expect(errors.map(({ property }) => property)).toEqual(invalid);
  });
});
