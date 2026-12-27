import 'reflect-metadata';
import { describe, expect, it } from 'vitest';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { CustomerNameDto } from './customer.name.dto';
import { IntegrationGroupDto } from './integration.group.dto';

describe('CustomerNameDto', () => {
  const check = (body: unknown) =>
    validate(plainToInstance(CustomerNameDto, body));

  it('trims the name', async () => {
    const dto = plainToInstance(CustomerNameDto, { name: '  Acme  ' });
    expect(await validate(dto)).toEqual([]);
    expect(dto.name).toBe('Acme');
  });

  it('accepts 1 to 100 characters after trimming', async () => {
    expect(await check({ name: 'a' })).toEqual([]);
    expect(await check({ name: ` ${'a'.repeat(100)} ` })).toEqual([]);
    expect(await check({ name: 'a'.repeat(101) })).toHaveLength(1);
    expect(await check({ name: '   ' })).toHaveLength(1);
  });

  it('rejects a missing or non-string name', async () => {
    expect(await check({})).toHaveLength(1);
    expect(await check({ name: 5 })).toHaveLength(1);
  });
});

describe('IntegrationGroupDto', () => {
  const check = (body: unknown) =>
    validate(plainToInstance(IntegrationGroupDto, body));

  it('accepts an id, and empty values that remove the channel from its group', async () => {
    expect(await check({ group: 'cust-1' })).toEqual([]);
    expect(await check({ group: '' })).toEqual([]);
    expect(await check({ group: null })).toEqual([]);
    expect(await check({})).toEqual([]);
  });

  it('rejects anything that is not a string', async () => {
    expect(await check({ group: { not: 'x' } })).toHaveLength(1);
  });
});
