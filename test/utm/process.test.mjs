import test from 'node:test';
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const request = (idempotency_key = 'process-new-one') => {
  const input = JSON.parse(readFileSync(new URL('../fixtures/core/request.json', import.meta.url)));
  delete input.utm_campaign;
  return { ...input, operation: 'new', idempotency_key };
};

async function environment(t) {
  const directory = await mkdtemp(join(tmpdir(), 'utm-process-'));
  const state = { intents: {}, deployments: [], dispatches: [], verifications: [] };
  const server = createServer(async (req, res) => {
    try {
      if (req.method === 'GET') {
        state.verifications.push(req.url);
        const file = state.deployments.at(-1)?.files[req.url.slice(1) + 'index.html'];
        res.writeHead(file ? 200 : 404, { 'content-type': 'text/html' });
        return res.end(file ? Buffer.from(file, 'base64') : 'missing');
      }
      const chunks = []; for await (const chunk of req) chunks.push(chunk);
      const { method, args } = JSON.parse(Buffer.concat(chunks));
      let result;
      if (method === 'intent') {
        const key = JSON.stringify([args.requester.tenant_id, args.requester.principal, args.idempotency_key]);
        const old = state.intents[key];
        if (old && old.canonical_args_hash !== args.canonical_args_hash) throw Object.assign(Error('Hub key conflict'), { code: 'conflict' });
        const intent = old ?? (state.intents[key] = { ...args, id: `intent-${Object.keys(state.intents).length + 1}` });
        result = { intent_id: intent.id, status: 'approved' };
      } else if (method === 'dispatch') {
        if (state.dispatches.includes(args.executionId)) throw Object.assign(Error('dispatch CAS'), { code: 'conflict' });
        state.dispatches.push(args.executionId); result = {};
      } else if (method === 'deploy') {
        result = { ...args, id: `dpl_${state.deployments.length + 1}`, readyState: 'READY', promoted: true };
        state.deployments.push(result);
      } else if (method === 'production') result = state.deployments.at(-1) ?? null;
      else if (method === 'find') result = state.deployments.find(d => d.meta.gxg_intent_id === args.intentId) ?? null;
      else throw Error('Unknown fixture method');
      await writeFile(join(directory, 'synthetic-provider-evidence.json'), JSON.stringify(state));
      res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(result));
    } catch (error) { res.writeHead(409, { 'content-type': 'application/json' }); res.end(JSON.stringify({ code: error.code ?? 'internal_error', message: error.message })); }
  });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(async () => { await new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }); await rm(directory, { recursive: true, force: true }); });
  const service = `http://127.0.0.1:${server.address().port}`;
  const start = async config => {
    const child = fork(new URL('../fixtures/utm/process.mjs', import.meta.url), [], { stdio: ['ignore', 'ignore', 'pipe', 'ipc'] });
    let stderr = '', answer;
    child.stderr.on('data', bytes => { stderr += bytes; });
    child.on('message', value => { if (!value.ready) answer = value; });
    const done = once(child, 'exit').then(([code]) => ({ code, ...answer, stderr }));
    t.after(() => { if (child.exitCode === null) child.kill(); });
    const [ready] = await once(child, 'message');
    assert.equal(ready.ready, true);
    return { pid: ready.pid, go: () => { child.send({ directory, service, ...config }); return done; } };
  };
  const run = async config => (await start(config)).go();
  const ledger = async () => JSON.parse(await readFile(join(directory, 'landing-identities.json'), 'utf8'));
  return { directory, service, state, start, run, ledger };
}

function good(result) { assert.equal(result.code, 0, result.stderr); assert.equal(result.error, undefined, JSON.stringify(result.error)); return result.result; }

test('[A6.2][AC-2] independent OS processes allocate concurrently without ordinals or lost live pages', async t => {
  const h = await environment(t);
  const processes = await Promise.all(['one', 'two', 'three'].map(key => h.start({ input: request(`concurrent-${key}`), execute: true })));
  assert.equal(new Set(processes.map(p => p.pid)).size, 3);
  const results = (await Promise.all(processes.map(p => p.go()))).map(good);
  assert.equal(new Set(results.map(r => r.landing_id)).size, 3);
  assert.equal(new Set(results.map(r => new URL(r.planned_utm_urls.a).searchParams.get('utm_campaign'))).size, 3);
  const disk = await h.ledger();
  assert.equal(Object.keys(disk.landings).length, 3);
  assert.equal(Object.keys(disk.requests).length, 3);
  assert.equal(h.state.deployments.length, 3);
  for (const result of results) {
    assert.equal(disk.landings[result.landing_id].campaign, result.landing_id);
    const response = await fetch(h.service + new URL(result.planned_utm_urls.a).pathname);
    assert.equal(response.status, 200);
    assert.ok((await response.text()).includes(result.landing_id));
  }
});

test('[A6.2][A6.4] same-key OS races converge on one pinned record; changed-input races conflict', async t => {
  const h = await environment(t), input = request();
  const [a, b] = await Promise.all([h.start({ input, latest: 1 }), h.start({ input, latest: 2 })]);
  const [one, two] = (await Promise.all([a.go(), b.go()])).map(good);
  assert.deepEqual(one, two);
  assert.equal(Object.keys((await h.ledger()).requests).length, 1);
  assert.equal(Object.keys(h.state.intents).length, 1);
  const changed = request('changed-key-race');
  const other = { ...changed, hypothesis: { ...changed.hypothesis, statement: 'Other approved content' } };
  const contenders = await Promise.all([h.start({ input: changed }), h.start({ input: other })]);
  const results = await Promise.all(contenders.map(p => p.go()));
  assert.equal(results.filter(r => r.error?.code === 'conflict').length, 1);
  assert.equal(results.filter(r => r.result).length, 1);
  assert.equal(Object.keys(h.state.intents).length, 2);
});

test('[A6.5][AC-5][A6.4] process A exits; process B retries persisted pins, intent and live URLs without another POST', async t => {
  const h = await environment(t), input = { ...request(), channel_context: { source: 'newsletter', medium: 'email' } };
  const a = await h.run({ input, execute: true });
  const first = good(a);
  const b = await h.run({ input, latestUnavailable: true });
  const retried = good(b);
  assert.notEqual(a.pid, b.pid);
  assert.equal(retried.landing_id, first.landing_id);
  assert.deepEqual(retried.planned_utm_urls, first.planned_utm_urls);
  assert.deepEqual(retried.live_utm_urls, first.planned_utm_urls);
  assert.equal(retried.intent_id, first.intent_id);
  const record = Object.values((await h.ledger()).requests)[0];
  assert.equal(record.plan.intent.canonical_args.profile_version, 1);
  assert.equal(record.intentId, first.intent_id);
  assert.equal(record.publication.utm_campaign, first.landing_id);
  const duplicate = await h.run({ input, execute: true, latestUnavailable: true });
  assert.equal(duplicate.error.code, 'conflict', 'dispatch CAS blocks duplicate execution');
  assert.equal(h.state.deployments.length, 1);
});

test('[A6.5][A6.4] crash after Hub accepts intent recovers exact reservation with a fresh assertion', async t => {
  const h = await environment(t), input = request();
  const crashed = await h.run({ input, crash: 'hub' });
  assert.equal(crashed.code, 73);
  const saved = Object.values((await h.ledger()).requests)[0];
  assert.equal(saved.intentId, undefined);
  const recovered = good(await h.run({ input, latestUnavailable: true }));
  assert.equal(recovered.landing_id, saved.publication.landing_id);
  assert.deepEqual(recovered.planned_utm_urls, saved.plan.planned_utm_urls);
  assert.equal(Object.keys(h.state.intents).length, 1);
  assert.equal(Object.values((await h.ledger()).requests)[0].intentId, recovered.intent_id);
  assert.equal(h.state.deployments.length, 0);
});

test('[A6.5][A6.4] lost provider response remains unknown across processes until reconcile; no duplicate effect', async t => {
  const h = await environment(t), input = request();
  const first = await h.run({ input, execute: true, loseResponse: true });
  const result = good(first);
  assert.equal(first.outcome.status, 'outcome_unknown');
  assert.equal(good(await h.run({ input })).live_utm_urls, undefined);
  const retry = await h.run({ input, execute: true, execution: 'retry' });
  good(retry);
  assert.equal(retry.outcome.status, 'outcome_unknown');
  assert.equal(h.state.deployments.length, 1);
  assert.equal(good(await h.run({ reconcile: result.intent_id })).finding, 'executed');
  assert.deepEqual(good(await h.run({ input })).live_utm_urls, result.planned_utm_urls);
  assert.equal(h.state.deployments.length, 1);
});

test('[A6.6][AC-6] a new process republishes the same landing and preserves all earlier routes and bytes', async t => {
  const h = await environment(t), input = request();
  const first = good(await h.run({ input, execute: true }));
  const oldFiles = { ...h.state.deployments[0].files };
  const republish = { ...input, operation: 'republish', landing_id: first.landing_id, idempotency_key: 'new-revision-process' };
  republish.variants[0].seo.title = 'Changed content after restart';
  const second = good(await h.run({ input: republish, execute: true }));
  assert.equal(first.landing_id, second.landing_id);
  assert.equal(new URL(first.planned_utm_urls.a).search, new URL(second.planned_utm_urls.a).search);
  assert.notEqual(first.revision_id, second.revision_id);
  const latest = h.state.deployments.at(-1).files;
  // The waitlist page registry grows; every earlier entry stays as it was.
  for (const [path, bytes] of Object.entries(oldFiles)) if (path !== 'api/_lib/pages.json') assert.equal(latest[path], bytes);
  const pages = bytes => JSON.parse(Buffer.from(bytes, typeof bytes === 'string' ? 'base64' : undefined));
  assert.deepEqual({ ...pages(latest['api/_lib/pages.json']), ...pages(oldFiles['api/_lib/pages.json']) }, pages(latest['api/_lib/pages.json']));
  assert.equal(Object.keys((await h.ledger()).requests).length, 2);
  assert.equal((await fetch(h.service + new URL(second.planned_utm_urls.a).pathname)).status, 200);
});

test('[A6.5][A6.4] abrupt exit at durable fence and after provider POST preserves reconcile-only recovery', async t => {
  for (const crash of ['fence', 'effect']) {
    const h = await environment(t), input = request();
    assert.equal((await h.run({ input, execute: true, crash })).code, 73);
    const result = good(await h.run({ input, fastRecovery: true }));
    assert.equal(result.live_utm_urls, undefined);
    const retry = await h.run({ input, execute: true, execution: 'after-crash', fastRecovery: true });
    good(retry);
    assert.equal(retry.outcome.status, 'outcome_unknown');
    assert.equal(h.state.deployments.length, crash === 'effect' ? 1 : 0);
    const reconciled = good(await h.run({ reconcile: result.intent_id, fastRecovery: true }));
    assert.equal(reconciled.finding, crash === 'effect' ? 'executed' : 'not_executed');
    const checked = good(await h.run({ input, fastRecovery: true }));
    assert.deepEqual(checked.live_utm_urls, crash === 'effect' ? result.planned_utm_urls : undefined);
    assert.equal(h.state.deployments.length, crash === 'effect' ? 1 : 0);
  }
});
