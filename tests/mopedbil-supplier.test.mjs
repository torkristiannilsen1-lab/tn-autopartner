import assert from 'node:assert/strict';
import test from 'node:test';
import { createSupplierHandlers } from '../lib/mopedbil/supplier-handler.ts';

const now = Date.parse('2026-12-17T14:00:00.000Z');
const input = { idToken: 'fake.header.token', orderId: '10000000-0000-4000-8000-000000000001', dispatchId: '20000000-0000-4000-8000-000000000001', channel: 'supplier' };
const baseDelivery = { id: input.dispatchId, orderId: input.orderId, channel: 'supplier', status: 'sending', firstAttemptAt: new Date(now - 1000).toISOString(), leaseUntil: new Date(now + 60000).toISOString(), recipient: 'supplier@example.test', subject: 'Bestilling – Testfirma', text: 'Bestilling\nFirma: Testfirma\nModell: Testbil' };
function request(value = input, { method = 'POST', origin = 'https://baremopedbil.no', headers = {} } = {}) {
  const h = new Headers({ 'Content-Type': 'application/json', ...headers });
  if (origin !== null) h.set('Origin', origin);
  return new Request('https://www.tnautopartner.no/api/mopedbil/supplier', { method, headers: h, ...(method === 'POST' ? { body: typeof value === 'string' || value instanceof Uint8Array ? value : JSON.stringify(value) } : {}) });
}
function setup(overrides = {}) {
  const fetches = [], sends = [];
  const handlers = createSupplierHandlers({
    now: () => now,
    getConfig: () => ({ apiKey: 'FAKE-test-config', fromEmail: 'post@tnautopartner.no' }),
    fetch: async (...args) => { fetches.push(args); return Response.json({ delivery: baseDelivery }); },
    send: async (...args) => { sends.push(args); return { data: { id: 'fake-provider-receipt' } }; },
    ...overrides,
  });
  return { handlers, fetches, sends };
}

test('verified frozen supplier and workshop payloads alone reach the provider', async () => {
  for (const channel of ['supplier', 'workshop']) {
    const callback = [], frozen = { ...baseDelivery, channel };
    const s = setup({ fetch: async (...args) => { callback.push(args); return Response.json({ delivery: frozen, canSend: false }); } });
    const response = await s.handlers.POST(request({ ...input, channel }));
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { success: true, reference: input.dispatchId });
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal(callback.length, 1);
    const [url, options] = callback[0];
    assert.equal(url, 'https://baremopedbil.no/api/portal/request');
    assert.equal(options.redirect, 'manual');
    assert.equal(options.method, 'POST');
    assert.deepEqual(options.headers, { 'Content-Type': 'application/json', Origin: 'https://baremopedbil.no' });
    assert.deepEqual(JSON.parse(options.body), { idToken: input.idToken, path: '/orders/' + input.orderId + '/supplier?channel=' + channel, method: 'GET' });
    assert.ok(!url.includes(input.idToken)); assert.ok(!JSON.stringify(options.headers).includes(input.idToken));
    assert.deepEqual(s.sends[0], ['FAKE-test-config', { from: 'Bare Mopedbil <post@tnautopartner.no>', to: [frozen.recipient], replyTo: 'post@tnautopartner.no', subject: frozen.subject, text: frozen.text }, { idempotencyKey: 'bare-supplier/' + input.dispatchId }]);
  }
});

test('GET readiness never contacts portal/provider or exposes configuration', async () => {
  for (const [config, ready] of [[{ apiKey: 'FAKE-config', fromEmail: 'post@tnautopartner.no' }, true], [{ fromEmail: 'post@tnautopartner.no' }, false], [{ apiKey: 'FAKE-config', fromEmail: 'bad\nfrom' }, false]]) {
    const s = setup({ getConfig: () => config });
    assert.deepEqual(await (await s.handlers.GET(request(null, { method: 'GET', origin: null }))).json(), { ready });
    assert.equal(s.fetches.length + s.sends.length, 0);
  }
  const s = setup();
  assert.equal((await s.handlers.POST(request(null, { method: 'GET' }))).status, 405);
  assert.equal((await s.handlers.GET(request())).status, 405);
});

test('origin, JSON, exact fields and bounded token/UUID validation precede all outbound calls', async () => {
  const s = setup();
  for (const origin of [null, 'null', 'http://baremopedbil.no', 'https://baremopedbil.no.evil.test', 'https://tnautopartner.no']) assert.equal((await s.handlers.POST(request(input, { origin }))).status, 403);
  assert.equal((await s.handlers.POST(request(input, { headers: { 'Content-Type': 'text/plain' } }))).status, 415);
  for (const malformed of [null, [], {}, '{', { ...input, recipient: 'other@example.test' }, { ...input, text: 'Injected' }, { ...input, subject: 'Injected' }, { ...input, idToken: '' }, { ...input, idToken: 'a.b.c\n' }, { ...input, idToken: 'a'.repeat(16400) }, { ...input, orderId: '../other' }, { ...input, dispatchId: 'invalid' }, { ...input, channel: 'ours' }, { ...input, channel: null }]) assert.equal((await s.handlers.POST(request(malformed))).status, 400);
  assert.equal(s.fetches.length + s.sends.length, 0);
});

test('raw oversized bodies, misleading lengths and invalid UTF-8 cannot reach portal/provider', async () => {
  const s = setup();
  for (const req of [request(' '.repeat(20481)), request(input, { headers: { 'Content-Length': '20481' } }), request(input, { headers: { 'Content-Length': '-1' } })]) assert.equal((await s.handlers.POST(req)).status, 413);
  assert.equal((await s.handlers.POST(request(new Uint8Array([0xff, 0xfe])))).status, 400);
  assert.equal(s.fetches.length + s.sends.length, 0);
});

test('missing or throwing email configuration never sends or returns its values', async () => {
  for (const getConfig of [() => ({}), () => ({ apiKey: 'FAKE-config', fromEmail: 'x\nBcc:bad@example.test' }), () => { throw new Error('SECRET-config'); }]) {
    const s = setup({ getConfig });
    const response = await s.handlers.POST(request());
    assert.equal(response.status, 503); assert.equal((await response.json()).code, 'email_unavailable');
    assert.equal(s.fetches.length + s.sends.length, 0);
  }
});

test('owner authorization, not claimed identity or origin, controls sending', async () => {
  for (const status of [401, 403, 404, 409, 429, 500, 503]) {
    const s = setup({ fetch: async () => Response.json({ delivery: baseDelivery, error: 'SECRET-backend' }, { status }) });
    const response = await s.handlers.POST(request());
    assert.equal(response.status, status === 401 || status === 403 || status === 429 ? status : status === 404 || status === 409 ? 409 : 503);
    assert.equal(s.sends.length, 0); assert.doesNotMatch(await response.text(), /SECRET|supplier@example|fake\.header/);
  }
});

test('portal redirects are never followed and never result in email', async () => {
  let calls = 0;
  const s = setup({ fetch: async (_url, options) => { calls++; assert.equal(options.redirect, 'manual'); return new Response(null, { status: 307, headers: { Location: 'https://untrusted.example.test' } }); } });
  assert.equal((await s.handlers.POST(request())).status, 503);
  assert.equal(calls, 1); assert.equal(s.sends.length, 0);
});

test('untrusted, oversized and malformed portal responses never reach provider', async () => {
  const responses = [() => new Response('{'), () => new Response('{}', { headers: { 'Content-Type': 'text/html' } }), () => Response.json({}, { headers: { 'Content-Length': '65537' } }), () => new Response(' '.repeat(65537), { headers: { 'Content-Type': 'application/json' } }), () => Response.json([]), () => Response.json({ delivery: null })];
  for (const makeResponse of responses) {
    const s = setup({ fetch: async () => makeResponse() });
    const response = await s.handlers.POST(request());
    assert.ok([409, 503].includes(response.status)); assert.equal(s.sends.length, 0);
  }
});

test('dispatch identity, status, time, recipient and frozen content must all be valid', async () => {
  const variants = [
    { id: input.orderId }, { orderId: input.dispatchId }, { channel: 'workshop' },
    ...['not_sent', 'sent', 'failed', 'unknown', 'expired', null].map(status => ({ status })),
    { firstAttemptAt: null }, { firstAttemptAt: 'not-a-date' }, { firstAttemptAt: '2026-12-17' },
    { firstAttemptAt: new Date(now + 1).toISOString() }, { firstAttemptAt: new Date(now - 23 * 3600000).toISOString() },
    { firstAttemptAt: '2026-02-31T12:00:00.000Z' },
    { leaseUntil: null }, { leaseUntil: 'not-a-date' }, { leaseUntil: new Date(now).toISOString() }, { leaseUntil: new Date(now - 1).toISOString() },
    { recipient: 'not-an-email' }, { recipient: 'ok@example.test\nBcc: other@example.test' },
    { subject: '' }, { subject: 'x\nBcc: other@example.test' }, { subject: 'x'.repeat(251) },
    { text: '' }, { text: 'x'.repeat(15000) }, { text: 'x\u0000y' },
  ];
  for (const variant of variants) {
    const s = setup({ fetch: async () => Response.json({ delivery: { ...baseDelivery, ...variant } }) });
    assert.equal((await s.handlers.POST(request())).status, 409, JSON.stringify(variant)); assert.equal(s.sends.length, 0);
  }
  const s = setup({ fetch: async () => Response.json({ delivery: { ...baseDelivery, firstAttemptAt: new Date(now - 23 * 3600000 + 1).toISOString() } }) });
  assert.equal((await s.handlers.POST(request())).status, 200);
});

test('cancellation after dispatch claim still prevents supplier and workshop mail', async () => {
  for (const reason of ['cancellation_pending', 'cancellation_confirmed']) {
    const s = setup({ fetch: async () => Response.json({ delivery: baseDelivery, reason }) });
    assert.equal((await s.handlers.POST(request())).status, 409); assert.equal(s.sends.length, 0);
  }
});

test('callback timeout aborts the request before any provider call', async () => {
  let signal;
  const s = setup({ portalTimeoutMs: 5, fetch: async (_url, options) => { signal = options.signal; return new Promise(() => {}); } });
  assert.equal((await s.handlers.POST(request())).status, 503);
  assert.equal(signal.aborted, true); assert.equal(s.sends.length, 0);
});

test('provider errors, missing acknowledgements and timeout never produce false success', async () => {
  for (const send of [async () => ({ error: { message: 'SECRET-provider' } }), async () => ({ data: {} }), async () => ({ data: { id: '  ' } }), async () => { throw new Error('SECRET-token'); }, async () => new Promise(() => {})]) {
    const s = setup({ send, sendTimeoutMs: 5 });
    const response = await s.handlers.POST(request());
    assert.equal(response.status, 502); const body = await response.text();
    assert.equal(JSON.parse(body).code, 'delivery_unknown'); assert.doesNotMatch(body, /SECRET|FAKE|fake\.header/);
  }
  const s = setup({ send: async () => ({ error: { statusCode: 429, message: 'SECRET-rate' } }) });
  assert.deepEqual(await (await s.handlers.POST(request())).json(), { success: false, code: 'rate_limited', retryable: true });
});

test('retry always reauthorizes and uses identical provider key and frozen payload', async () => {
  const s = setup();
  await s.handlers.POST(request()); await s.handlers.POST(request());
  assert.equal(s.fetches.length, 2); assert.equal(s.sends.length, 2); assert.deepEqual(s.sends[0], s.sends[1]);
  let callbackCount = 0;
  const changed = setup({ fetch: async () => Response.json({ delivery: { ...baseDelivery, status: ++callbackCount === 1 ? 'sending' : 'sent' } }) });
  assert.equal((await changed.handlers.POST(request())).status, 200);
  assert.equal((await changed.handlers.POST(request())).status, 409); assert.equal(changed.sends.length, 1);
});
