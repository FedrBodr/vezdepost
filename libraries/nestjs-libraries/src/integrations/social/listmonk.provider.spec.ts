import { inspect } from 'util';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ListmonkProvider } from './listmonk.provider';

const username = 'fixture-user';
const password = 'fixture-pass';
const basic = Buffer.from(`${username}:${password}`).toString('base64');
const url = 'https://listmonk.example';

const connect = (address = url) =>
  new ListmonkProvider().authenticate({
    code: Buffer.from(
      JSON.stringify({ url: address, username, password })
    ).toString('base64'),
    codeVerifier: 'verifier',
  });

let output: string[];

beforeEach(() => {
  output = [];
  for (const method of [
    'log',
    'info',
    'warn',
    'error',
    'debug',
    'trace',
    'dir',
    'table',
  ] as const) {
    vi.spyOn(console, method).mockImplementation((...args) => {
      output.push(
        args.map((arg) => inspect(arg, { depth: null })).join(' ')
      );
    });
  }
});

afterEach(() => {
  vi.restoreAllMocks();
});

const expectNeutralOutput = () => {
  const printed = output.join('\n');
  for (const value of [
    username,
    password,
    basic,
    Buffer.from(username).toString('base64'),
    Buffer.from(password).toString('base64'),
  ]) {
    expect(printed).not.toContain(value);
  }
};

describe('ListmonkProvider authenticate', () => {
  it('returns the channel details and prints nothing on success', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          data: {
            'app.site_name': 'My list',
            'app.logo_url': 'https://listmonk.example/logo.png',
          },
        }),
        { status: 200 }
      )
    );

    await expect(connect()).resolves.toEqual({
      refreshToken: basic,
      accessToken: basic,
      expiresIn: expect.any(Number),
      id: Buffer.from(url).toString('base64'),
      name: 'My list',
      picture: 'https://listmonk.example/logo.png',
      username: 'My list',
    });
    expect(fetchMock).toHaveBeenCalledWith(
      `${url}/api/settings`,
      expect.objectContaining({
        headers: expect.objectContaining({ Authorization: `Basic ${basic}` }),
      })
    );
    expect(output).toEqual([]);
  });

  it.each([
    [401, 'refresh_token'],
    [403, 'bad_body'],
  ])('reports the reason of a %i response', async (status, type) => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({ username, password, authorization: `Basic ${basic}` }),
        { status }
      )
    );

    await expect(connect()).resolves.toBe('Invalid credentials');
    expectNeutralOutput();
    expect(output.join('\n')).toContain(type);
  });

  it('reports the reason of a response that is not JSON', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(password, { status: 200 })
    );

    await expect(connect()).resolves.toBe('Invalid credentials');
    expectNeutralOutput();
    expect(output.join('\n')).toContain('SyntaxError');
  });

  it('reports the reason of a network failure', async () => {
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(
      new TypeError('fetch failed', {
        cause: Object.assign(new Error('connect ECONNREFUSED'), {
          code: 'ECONNREFUSED',
        }),
      })
    );

    await expect(connect()).resolves.toBe('Invalid credentials');
    expectNeutralOutput();
    expect(output.join('\n')).toContain('ECONNREFUSED');
  });

  it('tells a blocked address apart from other failures', async () => {
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(
      new TypeError('fetch failed', { cause: new Error('Blocked IP') })
    );

    await expect(connect()).resolves.toBe('Invalid credentials');
    expectNeutralOutput();
    expect(output.join('\n')).toContain("cause: 'Error'");
  });

  // The real fetch rejects these addresses before any request is made.
  it.each([
    `https://${username}:${password}@listmonk.example`,
    `https://[${username}:${password}`,
  ])('reports the reason of an unusable address', async (address) => {
    await expect(connect(address)).resolves.toBe('Invalid credentials');
    expectNeutralOutput();
    expect(output.join('\n')).toContain('TypeError');
  });
});
