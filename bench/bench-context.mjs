#!/usr/bin/env node
/**
 * Hot-path benchmark for @dudousxd/nestjs-context. Runs against BUILT roots, so the same
 * script measures a baseline checkout and a branch.
 *
 *   node bench/bench-context.mjs --base <root> --branch <root> [--rounds 7] [--ms 80]
 *
 * Every round starts one fresh process per root, in alternating order. Reports CPU time per
 * call (process.cpuUsage), median [min-max] of the rounds, plus how many times each case
 * asks the OS for random bytes (a count, not a timing).
 */
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import { syncBuiltinESMExports } from 'node:module';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const arg = (name, fallback) => {
  const at = process.argv.indexOf(`--${name}`);
  return at === -1 ? fallback : process.argv[at + 1];
};
const ms = Number(arg('ms', 80));
const child = arg('child');

if (child) {
  console.log(JSON.stringify(await measureAll(resolve(child))));
} else {
  const roots = { base: resolve(arg('base', '.')), branch: resolve(arg('branch', '.')) };
  const rounds = Number(arg('rounds', 7));
  const samples = { base: [], branch: [] };
  for (let round = 0; round < rounds; round++) {
    const order = round % 2 === 0 ? ['base', 'branch'] : ['branch', 'base'];
    for (const side of order) {
      const args = [fileURLToPath(import.meta.url), '--child', roots[side], '--ms', String(ms)];
      samples[side].push(JSON.parse(execFileSync(process.execPath, args, { encoding: 'utf8' })));
    }
  }
  report(samples);
}

async function measureAll(root) {
  let fills = 0;
  const realFill = crypto.randomFillSync;
  crypto.randomFillSync = (...args) => {
    fills++;
    return realFill(...args);
  };
  syncBuiltinESMExports();
  const lib = await import(pathToFileURL(join(root, 'packages/core/dist/index.js')).href);
  const { Context, ContextMiddleware } = lib;

  const clinic = { id: 'clinic-1', kind: 'clinic' };
  const unit = { id: 'unit-9', kind: 'unit', chain: [clinic] };
  const userRef = { type: 'user', id: '42' };
  const store = (tenant) => {
    let made;
    Context.run({ traceId: 'a'.repeat(32), userRef }, () => {
      Context.setTenant(tenant);
      made = Context.get();
    });
    return made;
  };
  const flat = store(clinic);
  const nested = store(unit);
  const legacy = { traceId: 'a'.repeat(32), tenantId: 't-1', userRef };
  const noop = () => {};
  const mw = new ContextMiddleware({});
  const traced = { headers: { traceparent: `00-${'4bf92f35'.repeat(4)}-00f067aa0ba902b7-01` } };
  const untraced = { headers: { host: 'localhost' } };
  const kinds = ['clinic'];
  const inside = (s, fn) => (n) => Context.run(s, () => loop(fn, n));
  const plain = (fn) => (n) => loop(fn, n);
  const carrier = Context.run(nested, () => Context.serialize());
  const header = Context.run(flat, () => Context.toBaggage());
  const namespaced = { tenantId: 'acme.tenant', userRef: 'acme.user' };

  const cases = {
    'middleware, no traceparent': [plain(() => mw.use(untraced, null, noop))],
    'middleware, with traceparent': [plain(() => mw.use(traced, null, noop))],
    'tenantId()': [inside(flat, () => Context.tenantId())],
    'tenant(), flat': [inside(flat, () => Context.tenant())],
    'tenantFilter(), flat': [inside(flat, () => Context.tenantFilter())],
    'tenantFilter(), plain tenantId': [inside(legacy, () => Context.tenantFilter())],
    'tenantFilter({kinds}), nested': [inside(nested, () => Context.tenantFilter({ kinds }))],
    'requireTenant(), nested': [inside(nested, () => Context.requireTenant())],
    'tenants(), flat': [inside(flat, () => Context.tenants())],
    'setTenant(), nested': [inside(store(clinic), () => Context.setTenant(unit))],
    'serialize(), nested': [inside(nested, () => Context.serialize())],
    'deserialize(), nested': [plain(() => Context.deserialize(carrier, noop))],
    'deserialize(), plain tenantId': [plain(() => Context.deserialize(legacy, noop))],
    'toBaggage(), default keys': [inside(flat, () => Context.toBaggage())],
    'toBaggage(), custom keys': [inside(flat, () => Context.toBaggage()), { baggage: namespaced }],
    'fromBaggage()': [plain(() => Context.fromBaggage(header, noop))],
  };

  const out = {};
  for (const [name, [body, config]] of Object.entries(cases)) {
    Context.resetConfig();
    if (config) Context.configure(config);
    let n = 256;
    // Warm up and size the loop so each sample lasts about `ms`.
    for (;;) {
      const at = performance.now();
      body(n);
      const took = performance.now() - at;
      if (took >= ms / 2) {
        n = Math.max(1, Math.round((n * ms) / took));
        break;
      }
      n *= 2;
    }
    fills = 0;
    const cpu = process.cpuUsage();
    body(n);
    const used = process.cpuUsage(cpu);
    out[name] = {
      ns: ((used.user + used.system) * 1000) / n,
      fills: Number(((fills / n) * 1000).toFixed(1)),
    };
  }
  return out;
}

function loop(fn, n) {
  let last;
  for (let i = 0; i < n; i++) last = fn();
  return last;
}

function report(samples) {
  const stat = (runs, name) => {
    const all = runs.map((r) => r[name].ns).sort((a, b) => a - b);
    return { mid: all[Math.floor(all.length / 2)], min: all[0], max: all[all.length - 1] };
  };
  const show = (s) => `${s.mid.toFixed(0)} [${s.min.toFixed(0)}-${s.max.toFixed(0)}]`;
  console.log(
    '| Case | base, CPU ns/call | branch, CPU ns/call | CPU delta | random fills per 1000 calls |',
  );
  console.log('| --- | ---: | ---: | ---: | ---: |');
  for (const name of Object.keys(samples.base[0])) {
    const base = stat(samples.base, name);
    const branch = stat(samples.branch, name);
    const delta = ((branch.mid / base.mid - 1) * 100).toFixed(0);
    const fills = `${samples.base[0][name].fills} -> ${samples.branch[0][name].fills}`;
    console.log(`| ${name} | ${show(base)} | ${show(branch)} | ${delta}% | ${fills} |`);
  }
}
