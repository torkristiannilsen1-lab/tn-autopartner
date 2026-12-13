import assert from 'node:assert/strict';
import test from 'node:test';
import { ALLOWED_ORIGINS, createMopedbilHandlers, createRequestLimiter, validateMopedbilForm } from '../lib/mopedbil/handler.ts';

const origin = 'https://bare-mopedbil-utkast.tork91.chatgpt.site';
const valid = {
  requestId: '8b3a9689-c9fe-4a1e-9a17-c9fcd6012158',
  name: 'Kari Nordmann',
  email: 'kunde@example.com',
  phone: '+47 979 00 024',
  summary: 'BESTILLINGSGRUNNLAG – BARE MOPEDBIL\n\nVALGT BIL\nLigier JS60 Ultimate Sport\n\nUTSTYR\nVinterhjul\nStereo med basskasse',
  website: '',
};

function request(body = valid, { method = 'POST', requestOrigin = origin, headers = {} } = {}) {
  const h = new Headers({ 'Content-Type': 'application/json', 'X-Forwarded-For': '192.0.2.15', ...headers });
  if (requestOrigin != null) h.set('Origin', requestOrigin);
  return new Request('https://www.tnautopartner.no/api/mopedbil', {
    method,
    headers: h,
    ...(method === 'POST' ? { body: typeof body === 'string' ? body : JSON.stringify(body) } : {}),
  });
}

function setup(overrides = {}) {
  const calls = [];
  const handlers = createMopedbilHandlers({
    getConfig: () => ({ apiKey: 'test-secret-not-real', fromEmail: 'post@tnautopartner.no' }),
    send: async (...args) => { calls.push(args); return { data: { id: 'mock-provider-id' }, error: null }; },
    ...overrides,
  });
  return { handlers, calls };
}

test('validator accepts customer data and normalizes only safe whitespace', () => {
  const result = validateMopedbilForm({ ...valid, name: ' Kari Nordmann ', summary: 'Modell\r\nUtstyr\rPris' });
  assert.equal(result.ok, true);
  assert.equal(result.form.name, 'Kari Nordmann');
  assert.equal(result.form.summary, 'Modell\nUtstyr\nPris');
});

test('validator rejects wrong types, header injection, invalid contact fields and honeypot', () => {
  for (const malformed of [null, [], '', 5, {}, { ...valid, name: null }, { ...valid, summary: {} }]) {
    assert.equal(validateMopedbilForm(malformed).ok, false);
  }
  for (const [field, values] of Object.entries({
    requestId: ['not-a-uuid', '8b3a9689-c9fe-4a1e-1a17-c9fcd6012158'],
    name: ['Kari\nBcc: other@example.com', 'x'.repeat(101)],
    email: ['invalid', 'a@example.com\r\nBcc: bad@example.com', '<kunde@example.com>'],
    phone: ['123', '1234567', '+4797900024\n', 'abc97900024', '1234567890123456', '+47' + ' '.repeat(30) + '97900024'],
    summary: ['', 'x'.repeat(15001), 'Modell\u0000Utstyr'],
    website: ['https://spam.example', null, {}],
  })) {
    for (const value of values) assert.equal(validateMopedbilForm({ ...valid, [field]: value }).ok, false, `${field}: ${JSON.stringify(value)}`);
  }
});

test('accepted request has fixed recipient, replyTo, stable reference and clean forwardable order text', async () => {
  const { handlers, calls } = setup();
  const response = await handlers.POST(request({ ...valid, to: 'attacker@example.com', subject: 'Injected subject' }));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { success: true, reference: valid.requestId });
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal(response.headers.get('access-control-allow-origin'), origin);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0][1].to, ['post@tnautopartner.no']);
  assert.equal(calls[0][1].replyTo, valid.email);
  assert.equal(calls[0][1].subject, `Bestillingsgrunnlag – Bare Mopedbil [${valid.requestId}]`);
  assert.equal(calls[0][1].text, [
    `Referanse: ${valid.requestId}`,
    `Navn: ${valid.name}`,
    `E-post: ${valid.email}`,
    `Telefon: ${valid.phone}`,
    '',
    valid.summary,
  ].join('\n'));
  assert.doesNotMatch(calls[0][1].text, /pris|total|må bekreftes|kjøpsavtale/i);
  assert.deepEqual(calls[0][2], { idempotencyKey: `bare-mopedbil/${valid.requestId}` });
});

test('retry uses identical provider payload and idempotency key', async () => {
  const { handlers, calls } = setup();
  await handlers.POST(request());
  await handlers.POST(request());
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0], calls[1]);
});

test('all configured customer origins have preflight support; foreign and absent origins cannot send', async () => {
  const { handlers, calls } = setup();
  for (const allowed of ALLOWED_ORIGINS) {
    const response = await handlers.OPTIONS(request(null, { method: 'OPTIONS', requestOrigin: allowed }));
    assert.equal(response.status, 204);
    assert.equal(response.headers.get('access-control-allow-origin'), allowed);
    assert.equal(response.headers.get('access-control-allow-headers'), 'Content-Type');
    assert.equal(response.headers.get('vary'), 'Origin');
    assert.equal(await response.text(), '');
  }
  for (const invalid of [null, 'null', 'https://baremopedbil.no.evil.example', 'http://baremopedbil.no']) {
    const response = await handlers.POST(request(valid, { requestOrigin: invalid }));
    assert.equal(response.status, 403);
    assert.equal(response.headers.get('access-control-allow-origin'), null);
    const preflight = await handlers.OPTIONS(request(null, { method: 'OPTIONS', requestOrigin: invalid }));
    assert.equal(preflight.status, 403);
  }
  assert.equal(calls.length, 0);
});

test('invalid JSON, unsupported media and oversized raw bodies never reach provider', async () => {
  const { handlers, calls } = setup();
  const cases = [
    [request('{'), 400],
    [request({ ...valid, summary: {} }), 400],
    [request(valid, { headers: { 'Content-Type': 'text/plain' } }), 415],
    [request(valid, { headers: { 'Content-Length': '65537' } }), 413],
    [request(' '.repeat(65537)), 413],
    [request(JSON.stringify({ ...valid, summary: '界'.repeat(15001) })), 400],
  ];
  for (const [input, status] of cases) {
    const response = await handlers.POST(input);
    assert.equal(response.status, status);
    assert.equal(response.headers.get('access-control-allow-origin'), origin);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.notEqual((await response.json()).success, true);
  }
  assert.equal(calls.length, 0);
});

test('GET only reveals readiness, and missing configuration blocks sending', async () => {
  const { handlers, calls } = setup({ getConfig: () => ({ fromEmail: 'post@tnautopartner.no' }) });
  assert.deepEqual(await (await handlers.GET(request(null, { method: 'GET', requestOrigin: null }))).json(), { ready: false });
  assert.equal((await handlers.POST(request())).status, 503);
  assert.equal(calls.length, 0);
  const ready = setup().handlers;
  const response = await ready.GET(request(null, { method: 'GET' }));
  assert.deepEqual(await response.json(), { ready: true });
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal((await ready.GET(request(null, { method: 'GET', requestOrigin: 'https://evil.example' }))).status, 403);
});

test('provider error, absent receipt and thrown timeout never produce false success or expose secrets', async () => {
  const sends = [
    async () => ({ data: null, error: { message: 'SECRET-provider-error' } }),
    async () => ({ data: {} }),
    async () => ({ data: { id: '' } }),
    async () => { throw new Error('SECRET-timeout'); },
  ];
  for (const send of sends) {
    const { handlers } = setup({ send });
    const response = await handlers.POST(request());
    assert.equal(response.status, 502);
    const body = await response.text();
    assert.ok(!body.includes('SECRET'));
    assert.ok(!body.includes('test-secret-not-real'));
    assert.notEqual(JSON.parse(body).success, true);
  }
});

test('limiter bounds memory, limits unique requests, permits retry and expires old windows', () => {
  let now = 1000;
  const limiter = createRequestLimiter({ now: () => now, maxClients: 2, maxRequests: 2, windowMs: 10000 });
  assert.equal(limiter.check('client-a', 'one').allowed, true);
  assert.equal(limiter.check('client-a', 'two').allowed, true);
  assert.deepEqual(limiter.check('client-a', 'three'), { allowed: false, retryAfter: 10 });
  assert.equal(limiter.check('client-a', 'one').allowed, true);
  limiter.check('client-b', 'one');
  limiter.check('client-c', 'one');
  assert.equal(limiter.size(), 2);
  now = 11000;
  assert.equal(limiter.check('client-a', 'three').allowed, true);
  assert.equal(limiter.size(), 1);
});

test('handler returns 429 for new requests but allows retry of original UUID', async () => {
  const { handlers, calls } = setup({ limiter: createRequestLimiter({ maxRequests: 1 }) });
  assert.equal((await handlers.POST(request())).status, 200);
  const second = { ...valid, requestId: '8b3a9689-c9fe-4a1e-9a17-c9fcd6012159' };
  const denied = await handlers.POST(request(second));
  assert.equal(denied.status, 429);
  assert.ok(Number(denied.headers.get('retry-after')) > 0);
  assert.equal((await handlers.POST(request())).status, 200);
  assert.equal(calls.length, 2);
});
