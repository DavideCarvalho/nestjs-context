import { afterEach, describe, expect, it } from 'vitest';
import { encodeBaggage } from '../src/baggage.js';
import { Context, type ContextStore } from '../src/context.js';
import { matchTenant, type TenantRef } from '../src/tenancy.js';
import { randomTraceId, toTraceparent } from '../src/traceparent.js';

afterEach(() => Context.resetConfig());

const base: ContextStore = { traceId: 'a'.repeat(32) };

describe('pooled random ids', () => {
  it('never repeats an id across pool refills, whatever the mix of sizes', () => {
    const seen = new Set<string>();
    for (let i = 0; i < 5000; i++) {
      const traceId = randomTraceId();
      const spanId = toTraceparent(traceId).split('-')[2] as string;
      expect(traceId).toMatch(/^[0-9a-f]{32}$/);
      expect(spanId).toMatch(/^[0-9a-f]{16}$/);
      seen.add(traceId);
      seen.add(spanId);
    }
    expect(seen.size).toBe(10_000);
  });
});

describe('toBaggage', () => {
  const store = { ...base, tenantId: 'a b', userRef: { type: 'user', id: 'x:1' } };
  const header = (baggage?: Record<string, string | false>) => {
    Context.resetConfig();
    Context.configure({ ...(baggage && { baggage }), tenancy: { enabled: true } });
    return Context.withTenant({ id: 'a b', kind: 'clinic' }, () => {
      Context.set('userRef', store.userRef);
      return Context.toBaggage();
    });
  };

  it.each([
    ['default keys', undefined],
    ['custom keys', { tenantId: 'acme.t', userRef: 'acme.u', tenantKind: 'acme.k' }],
    ['a disabled field', { userRef: false as const }],
    ['colliding keys', { tenantId: 'k', userRef: 'k' }],
    ['integer-like keys', { tenantId: 'z', userRef: '1' }],
    ['a __proto__ key', { tenantId: '__proto__' }],
  ])('writes what the generic encoder writes with %s', (_name, map) => {
    const keys = { tenantId: 'tenantId', tenantKind: 'tenantKind', userRef: 'userRef', ...map };
    const entries: Record<string, string> = {};
    if (keys.tenantId) entries[keys.tenantId] = 'a b';
    if (keys.tenantKind) entries[keys.tenantKind] = 'clinic';
    if (keys.userRef) entries[keys.userRef] = 'user:x:1';
    expect(header(map)).toBe(encodeBaggage(entries));
  });

  it('follows a baggage map mutated after configure', () => {
    const baggage = { tenantId: 'one' };
    Context.configure({ baggage });
    const read = () => Context.run({ ...base, tenantId: 't' }, () => Context.toBaggage());
    expect(read()).toBe('one=t');
    baggage.tenantId = 'two';
    expect(read()).toBe('two=t');
  });
});

describe('default deserialize', () => {
  const read = (carrier: Record<string, unknown>) =>
    Context.deserialize({ traceId: 'a'.repeat(32), ...carrier }, () => Context.get());

  it('keeps tenant and tenantId in agreement', () => {
    const tenant = { id: 't', kind: 'clinic', source: 'app' };
    expect(read({ tenant })).toMatchObject({
      tenantId: 't',
      tenant: { id: 't', source: 'carrier' },
    });
    expect(read({ tenantId: 'other', tenant })).toEqual({
      traceId: base.traceId,
      tenantId: 'other',
    });
  });

  it('drops malformed tenants and families and copies the valid ones', () => {
    const family = { id: 1, kind: 'account', family: 'account' };
    const store = read({ tenant: { id: '' }, tenantFamilies: [null, { id: 'x' }, family] });
    expect(store).toEqual({
      traceId: base.traceId,
      tenantFamilies: [{ id: '1', kind: 'account', family: 'account', source: 'carrier' }],
    });
  });
});

describe('matchTenant', () => {
  const primary: TenantRef = {
    id: 'unit',
    kind: 'unit',
    source: 'app',
    chain: [
      { id: 'org', kind: 'organization' },
      { id: 'clinic', kind: 'clinic' },
      { id: 'unit', kind: 'unit' },
    ],
  };
  const account: TenantRef = { id: 'acc', kind: 'account', source: 'app', family: 'account' };

  it('never answers with objects of the stored refs', () => {
    for (const kinds of [undefined, ['unit'], ['clinic'], ['account']]) {
      const match = matchTenant(primary, [account], kinds, undefined);
      const stored = new Set<unknown>([primary, account, primary.chain, ...(primary.chain ?? [])]);
      const given = [match?.tenant, match?.tenant.chain, match?.chain, ...(match?.chain ?? [])];
      expect(given.filter((value) => value !== undefined && stored.has(value))).toEqual([]);
      const own = match?.tenant.chain;
      expect(own?.some((level) => match?.chain.includes(level)) ?? false).toBe(false);
    }
  });

  it('only considers other families when they are named', () => {
    expect(matchTenant(undefined, [account], undefined, undefined)).toBeUndefined();
    expect(matchTenant(undefined, [account], ['account'], undefined)?.tenant.id).toBe('acc');
    expect(matchTenant(primary, [account], undefined, 'account')?.tenant.id).toBe('acc');
    expect(matchTenant(primary, [account], ['clinic'], 'account')).toBeUndefined();
  });
});
