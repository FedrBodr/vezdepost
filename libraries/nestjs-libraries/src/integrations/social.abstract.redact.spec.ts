import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  BadBody,
  describeError,
  Disconnect,
  redactForStorage,
  redactTokens,
  RefreshToken,
  textForStorage,
} from './social.abstract';
import { ThreadsProvider } from './social/threads.provider';

afterEach(() => vi.restoreAllMocks());

describe('redactTokens', () => {
  it.each([
    'customInstanceDetails',
    'authorization',
    'Authorization',
    'password',
    'appSecret',
    'secret',
    'api_key',
    'apiKey',
    'access_token',
  ])('hides %s, in JSON and in a form', (field) => {
    expect(redactTokens(JSON.stringify({ [field]: 'x-fixture', a: 'b' }))).toBe(
      JSON.stringify({ [field]: '[redacted]', a: 'b' })
    );
    expect(redactTokens(`a=b&${field}=x-fixture&c=d`)).toBe(
      `a=b&${field}=[redacted]&c=d`
    );
  });

  it('hides a value inside JSON that is a string of another JSON', () => {
    const twice = JSON.stringify({
      a: JSON.stringify({ b: JSON.stringify({ token: 'x-fixture', c: 1 }) }),
    });

    const redacted = redactTokens(twice);

    expect(redacted).not.toContain('x-fixture');
    expect(JSON.parse(JSON.parse(JSON.parse(redacted).a).b)).toEqual({
      token: '[redacted]',
      c: 1,
    });
  });

  it('hides the whole value with quotes in it and a value cut in the middle', () => {
    expect(
      redactTokens(JSON.stringify({ password: 'a"b-fixture', c: 1 }))
    ).toBe('{"password":"[redacted]","c":1}');
    expect(redactTokens('{"token":"cut-fixt')).not.toContain('cut-fixt');
  });

  it('keeps the JSON around a form valid', () => {
    const text = JSON.stringify({
      a: JSON.stringify({ b: 'token=x-fixture' }),
    });
    expect(JSON.parse(JSON.parse(redactTokens(text)).a)).toEqual({
      b: 'token=[redacted]',
    });
  });

  it.each([0, 1, 2, 3])('keeps the JSON valid at depth %i', (depth) => {
    const values = { password: 'ends with \\', token: 'a\\"b\n"', name: 'x\\' };
    let text = JSON.stringify(values);
    for (let i = 0; i < depth; i++) {
      text = JSON.stringify({ text });
    }

    let redacted = redactTokens(text);
    for (let i = 0; i < depth; i++) {
      redacted = JSON.parse(redacted).text;
    }

    expect(JSON.parse(redacted)).toEqual({
      password: '[redacted]',
      token: '[redacted]',
      name: 'x\\',
    });
  });

  it.each([
    String.raw`{"data":"{\"token\":\"ab\\\/cd-fixture\",\"x\":1}"}`,
    String.raw`{"data":"{\"token\":\"ab\u0041-fixture\",\"x\":1}"}`,
  ])('hides a value that another encoder escaped its own way: %s', (text) => {
    const redacted = redactTokens(text);

    expect(redacted).not.toContain('-fixture');
    expect(JSON.parse(JSON.parse(redacted).data)).toEqual({
      token: '[redacted]',
      x: 1,
    });
  });

  it.each([
    ['backslashes', '\\'.repeat(300_000)],
    ['a value of backslashes', `"token":"${'\\'.repeat(300_000)}`],
    ['quotes', '"'.repeat(300_000)],
    ['names', '"token":'.repeat(50_000)],
    ['a long value', JSON.stringify({ token: 'x'.repeat(3_000_000) })],
  ])('takes no time on %s', (_name, text) => {
    const started = performance.now();
    redactTokens(text);
    expect(performance.now() - started).toBeLessThan(1_000);
  });

  it('leaves other text alone', () => {
    const text =
      '{"message":"The token expired","tokens":"3","password_hint":"x"}';
    expect(redactTokens(text)).toBe(text);
  });
});

describe('provider errors', () => {
  it.each([
    ['RefreshToken', RefreshToken],
    ['Disconnect', Disconnect],
    ['BadBody', BadBody],
  ])(
    '%s carries no credentials into the workflow history',
    (_name, Failure) => {
      const padding = 'p'.repeat(3_990);
      const error = new Failure(
        'threads',
        JSON.stringify({ error: 'bad', access_token: 'json-fixture' }),
        // cut inside the value when the cut comes before the cleaning
        `a=${padding}&access_token=body-fixture`,
        'message'
      );

      const [details] = error.details as [{ json: string; body: string }];
      expect(JSON.parse(details.json)).toEqual({
        error: 'bad',
        access_token: '[redacted]',
      });
      expect(details.body).not.toMatch(/body-/);
    }
  );
});

describe('redactForStorage', () => {
  it('keeps dates, numbers and empty values', () => {
    expect(
      redactForStorage({
        date: new Date(0),
        delay: 5,
        error: null,
        token: '',
        integration: null,
      })
    ).toEqual({
      date: '1970-01-01T00:00:00.000Z',
      delay: 5,
      error: null,
      token: '',
      integration: null,
    });
  });
});

describe('a text that cannot be cleaned', () => {
  // about 8 MB of one value overflow the stack of the regular expression
  const huge = `"token":"${'a\\n'.repeat(4_000_000)}x-fixture`;

  it('is replaced, never kept', () => {
    expect(redactTokens(huge)).toBe('[redacted]');
    expect(describeError(new Error(huge))).toBe('Error: [redacted]');
  });

  it('does not fail what is saved next to it', () => {
    expect(JSON.parse(textForStorage({ id: 'post', text: huge }))).toEqual({
      id: 'post',
      text: '[redacted]',
    });
  });

  it('is replaced as a whole when its shape is the problem', () => {
    const loop: any = { token: 'x-fixture' };
    loop.self = loop;
    expect(textForStorage(loop)).toBe('[redacted]');
  });
});

describe('a huge answer of a platform', () => {
  it('is cut before it is cleaned, a value on the edge is still hidden', () => {
    const [details] = new BadBody(
      'lemmy',
      `{"a":"${' '.repeat(64 * 1024 - 20)}","token":"edge-fixture"}`,
      '{}'
    ).details as [{ json: string }];
    expect(details.json).not.toContain('edge-');
  });
});

describe('logs', () => {
  it('describes an error by its name and text only', () => {
    const error = Object.assign(new Error('failed: access_token=x-fixture'), {
      config: { headers: { Authorization: 'Bearer y-fixture' } },
    });

    expect(describeError(error)).toBe('Error: failed: access_token=[redacted]');
    expect(describeError('token=x-fixture')).toBe('token=[redacted]');
    expect(describeError({ message: 'text' })).toBe('text');
  });

  it('Threads logs the answer without tokens', () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);

    new ThreadsProvider().handleErrors('{"access_token":"x-fixture"}');

    expect(JSON.stringify(log.mock.calls)).not.toContain('x-fixture');
  });
});
