const PORTAL_URL = "https://baremopedbil.no/api/portal/request";
const PORTAL_ORIGIN = "https://baremopedbil.no";
const REPLY_TO = "post@tnautopartner.no";
const MAX_REQUEST_BYTES = 20 * 1024;
const MAX_RESPONSE_BYTES = 64 * 1024;
const RETRY_WINDOW_MS = 23 * 60 * 60 * 1000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const EMAIL = /^[^\s@<>(),;:"\\]+@[^\s@<>(),;:"\\]+\.[^\s@<>(),;:"\\]+$/;
const SINGLE_LINE_CONTROL = /[\u0000-\u001f\u007f]/;
const MULTILINE_CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

type Channel = "supplier" | "workshop";
interface SendRequest { idToken: string; orderId: string; channel: Channel; dispatchId: string }
interface Delivery { id: string; orderId: string; channel: Channel; recipient: string; subject: string; text: string }
interface EmailPayload { from: string; to: string[]; replyTo: string; subject: string; text: string }
interface Dependencies {
  getConfig: () => { apiKey?: string; fromEmail?: string };
  send: (apiKey: string, payload: EmailPayload, options: { idempotencyKey: string }) => Promise<{ data?: { id?: string } | null; error?: unknown }>;
  fetch?: typeof globalThis.fetch;
  now?: () => number;
  portalTimeoutMs?: number;
  sendTimeoutMs?: number;
}

class InvalidBody extends Error {
  status: number;
  constructor(status: number) { super("invalid_body"); this.status = status; }
}
const record = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);
function json(payload: object, status = 200, extra: Record<string, string> = {}) {
  return new Response(JSON.stringify(payload), { status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", ...extra } });
}
function error(status: number, code: string, retryable = false) { return json({ success: false, code, retryable }, status); }
function isEmail(value: unknown): value is string {
  return typeof value === "string" && value.length <= 254 && value === value.trim() && EMAIL.test(value) && !SINGLE_LINE_CONTROL.test(value);
}
function configured(config: { apiKey?: string; fromEmail?: string }) { return typeof config.apiKey === "string" && Boolean(config.apiKey.trim()) && isEmail(config.fromEmail); }

async function boundedJson(input: Request | Response, maximum: number): Promise<unknown> {
  const declared = input.headers.get("content-length");
  if (declared !== null && (!/^\d+$/.test(declared) || Number(declared) > maximum)) throw new InvalidBody(413);
  if (!input.body) throw new InvalidBody(400);
  const reader = input.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let size = 0, content = "";
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      size += chunk.value.byteLength;
      if (size > maximum) { void reader.cancel().catch(() => {}); throw new InvalidBody(413); }
      content += decoder.decode(chunk.value, { stream: true });
    }
    return JSON.parse(content + decoder.decode()) as unknown;
  } finally { reader.releaseLock(); }
}

function validateRequest(value: unknown): SendRequest | null {
  if (!record(value) || Object.keys(value).length !== 4 || Object.keys(value).some(key => !["idToken", "orderId", "channel", "dispatchId"].includes(key))) return null;
  if (typeof value.idToken !== "string" || value.idToken.length > 16384 || !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(value.idToken)) return null;
  if (typeof value.orderId !== "string" || !UUID.test(value.orderId) || typeof value.dispatchId !== "string" || !UUID.test(value.dispatchId)) return null;
  if (value.channel !== "supplier" && value.channel !== "workshop") return null;
  return { idToken: value.idToken, orderId: value.orderId.toLowerCase(), dispatchId: value.dispatchId.toLowerCase(), channel: value.channel };
}

function validateDelivery(value: unknown, request: SendRequest, time: number): Delivery | null {
  if (!record(value) || !record(value.delivery)) return null;
  // Cancellation may occur after the portal claimed its durable send lease.
  if (value.reason === "cancellation_pending" || value.reason === "cancellation_confirmed") return null;
  const delivery = value.delivery;
  if (delivery.id !== request.dispatchId || delivery.orderId !== request.orderId || delivery.channel !== request.channel || delivery.status !== "sending") return null;
  if (typeof delivery.firstAttemptAt !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(delivery.firstAttemptAt)) return null;
  const firstAttempt = Date.parse(delivery.firstAttemptAt);
  if (!Number.isFinite(firstAttempt) || new Date(firstAttempt).toISOString() !== delivery.firstAttemptAt || firstAttempt > time || time - firstAttempt >= RETRY_WINDOW_MS) return null;
  if (typeof delivery.leaseUntil !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(delivery.leaseUntil)) return null;
  const leaseUntil = Date.parse(delivery.leaseUntil);
  if (!Number.isFinite(leaseUntil) || new Date(leaseUntil).toISOString() !== delivery.leaseUntil || leaseUntil <= time) return null;
  if (!isEmail(delivery.recipient) || typeof delivery.subject !== "string" || !delivery.subject.trim() || delivery.subject.length > 250 || SINGLE_LINE_CONTROL.test(delivery.subject)) return null;
  if (typeof delivery.text !== "string" || !delivery.text.trim() || delivery.text.length >= 15000 || MULTILINE_CONTROL.test(delivery.text)) return null;
  return { id: request.dispatchId, orderId: request.orderId, channel: request.channel, recipient: delivery.recipient, subject: delivery.subject, text: delivery.text };
}

function timeoutMs(value: number | undefined) { return Number.isFinite(value) && (value as number) > 0 ? Math.min(value as number, 10000) : 10000; }
async function timed<T>(work: Promise<T>, milliseconds: number, onTimeout?: () => void): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => { timer = setTimeout(() => { onTimeout?.(); reject(new Error("request_timeout")); }, milliseconds); });
  try { return await Promise.race([work, timeout]); } finally { clearTimeout(timer); }
}

export function createSupplierHandlers(dependencies: Dependencies) {
  const fetchRequest = dependencies.fetch || globalThis.fetch.bind(globalThis);
  const clock = dependencies.now || Date.now;
  return {
    async GET(request: Request) {
      if (request.method !== "GET") return error(405, "method_not_allowed");
      // No provider or portal calls; never return any configuration value.
      try { return json({ ready: configured(dependencies.getConfig()) }); } catch { return json({ ready: false }); }
    },
    async POST(request: Request) {
      if (request.method !== "POST") return error(405, "method_not_allowed");
      if (request.headers.get("origin") !== PORTAL_ORIGIN) return error(403, "invalid_origin");
      if (request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json") return error(415, "json_required");
      let parsed: unknown;
      try { parsed = await boundedJson(request, MAX_REQUEST_BYTES); }
      catch (cause) { return error(cause instanceof InvalidBody ? cause.status : 400, "invalid_request"); }
      const input = validateRequest(parsed);
      if (!input) return error(400, "invalid_request");
      let config: ReturnType<Dependencies["getConfig"]>;
      try { config = dependencies.getConfig(); } catch { return error(503, "email_unavailable", true); }
      if (!configured(config)) return error(503, "email_unavailable", true);
      const controller = new AbortController();
      let portal: { status: number; body?: unknown };
      try {
        portal = await timed((async () => {
          const response = await fetchRequest(PORTAL_URL, {
            method: "POST", redirect: "manual", signal: controller.signal,
            headers: { "Content-Type": "application/json", Origin: PORTAL_ORIGIN },
            body: JSON.stringify({ idToken: input.idToken, path: "/orders/" + input.orderId + "/supplier?channel=" + input.channel, method: "GET" }),
          });
          if (response.status !== 200) { void response.body?.cancel().catch(() => {}); return { status: response.status }; }
          if (response.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json") throw new Error("invalid_response");
          return { status: response.status, body: await boundedJson(response, MAX_RESPONSE_BYTES) };
        })(), timeoutMs(dependencies.portalTimeoutMs), () => controller.abort());
      } catch { return error(503, "portal_unavailable", true); }
      if (portal.status !== 200) {
        if (portal.status === 401 || portal.status === 403) return error(portal.status, "owner_authorization_required");
        if (portal.status === 429) return error(429, "rate_limited", true);
        if (portal.status === 404 || portal.status === 409) return error(409, "dispatch_unavailable");
        return error(503, "portal_unavailable", true);
      }
      const delivery = validateDelivery(portal.body, input, clock());
      if (!delivery) return error(409, "dispatch_not_sendable");
      try {
        const result = await timed(dependencies.send(config.apiKey!, {
          from: `Bare Mopedbil <${config.fromEmail}>`, to: [delivery.recipient], replyTo: REPLY_TO,
          subject: delivery.subject, text: delivery.text,
        }, { idempotencyKey: "bare-supplier/" + delivery.id }), timeoutMs(dependencies.sendTimeoutMs ?? 8000));
        if (record(result.error) && result.error.statusCode === 429) return error(429, "rate_limited", true);
        if (result.error || typeof result.data?.id !== "string" || !result.data.id.trim()) return error(502, "delivery_unknown", true);
        return json({ success: true, reference: delivery.id });
      } catch { return error(502, "delivery_unknown", true); }
    },
  };
}
