import { Redis } from 'ioredis';

// Create a mock Redis implementation for testing environments
class MockRedis {
  private data: Map<string, any> = new Map();
  private expiresAt: Map<string, number> = new Map();

  // Synchronous, so that a command never interleaves with another one
  private read(key: string) {
    return this.has(key) ? this.data.get(key) : undefined;
  }

  private has(key: string) {
    if ((this.expiresAt.get(key) ?? Infinity) <= Date.now()) {
      this.data.delete(key);
      this.expiresAt.delete(key);
    }
    return this.data.has(key);
  }

  async get(key: string) {
    return this.read(key);
  }

  async set(key: string, value: any, ...args: Array<string | number>) {
    if (args.includes('NX') && this.has(key)) {
      return null;
    }
    if (args.includes('XX') && !this.has(key)) {
      return null;
    }
    this.data.set(key, value);
    this.expiresAt.delete(key);
    if (args.includes('EX')) {
      await this.pexpire(key, +args[args.indexOf('EX') + 1] * 1000);
    }
    if (args.includes('PX')) {
      await this.pexpire(key, +args[args.indexOf('PX') + 1]);
    }
    return 'OK';
  }

  async incrby(key: string, by: number) {
    const value = Number(this.read(key) || 0) + Number(by);
    this.data.set(key, String(value));
    return value;
  }

  async ttl(key: string) {
    if (!this.has(key)) {
      return -2;
    }
    const at = this.expiresAt.get(key);
    return at === undefined ? -1 : Math.round((at - Date.now()) / 1000);
  }

  async del(key: string) {
    this.data.delete(key);
    this.expiresAt.delete(key);
    return 1;
  }

  async getdel(key: string) {
    const value = this.read(key);
    this.del(key);
    return value;
  }

  async rpush(key: string, value: any) {
    this.data.set(key, [...(this.read(key) || []), value]);
    return this.data.get(key).length;
  }

  async lrange(key: string, start: number, end: number) {
    const list = this.read(key) || [];
    return list.slice(start, end === -1 ? undefined : end + 1);
  }

  async zadd(key: string, score: number, member: string) {
    const scores = this.read(key) || {};
    this.data.set(key, { ...scores, [member]: +score });
    return member in scores ? 0 : 1;
  }

  async zrange(key: string, start: number, end: number) {
    const members = Object.entries<number>(this.read(key) || {})
      .sort(([a, x], [b, y]) => x - y || (a < b ? -1 : 1))
      .map(([member]) => member);
    return members.slice(start, +end === -1 ? undefined : +end + 1);
  }

  async zrem(key: string, member: string) {
    const { [member]: removed, ...rest } = this.read(key) || {};
    this.data.set(key, rest);
    return removed === undefined ? 0 : 1;
  }

  async expire(key: string, seconds: number) {
    return this.pexpire(key, seconds * 1000);
  }

  async pexpire(key: string, ms: number) {
    if (!this.has(key)) {
      return 0;
    }
    this.expiresAt.set(key, Date.now() + +ms);
    return 1;
  }

  // Knows one shape of a script only: act on the key if it holds the token
  async eval(
    script: string,
    _keys: number,
    key: string,
    token: string,
    ms?: number
  ) {
    if (this.read(key) !== token) {
      return 0;
    }
    return script.includes("'del'") ? this.del(key) : this.pexpire(key, +ms!);
  }

  // Add other Redis methods as needed for your tests
}

// Use real Redis if REDIS_URL is defined, otherwise use MockRedis
export const ioRedis = process.env.REDIS_URL
  ? new Redis(process.env.REDIS_URL, {
      maxRetriesPerRequest: null,
      connectTimeout: 10000,
    })
  : (new MockRedis() as unknown as Redis); // Type cast to Redis to maintain interface compatibility
