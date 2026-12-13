export const ALLOWED_ORIGINS = new Set([
  "https://bare-mopedbil-utkast.tork91.chatgpt.site",
  "https://baremopedbil.no",
  "https://www.baremopedbil.no",
  "https://www.tnautopartner.no",
  "https://tnautopartner.no",
]);

const MAX_BODY_BYTES = 64 * 1024;
const RECIPIENT = "post@tnautopartner.no";
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const EMAIL_PATTERN = /^[^\s@<>(),;:"\\]+@[^\s@<>(),;:"\\]+\.[^\s@<>(),;:"\\]+$/;
const SINGLE_LINE_CONTROL = /[\u0000-\u001f\u007f]/;
const MULTILINE_CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

export interface MopedbilForm {
  requestId: string;
  name: string;
  email: string;
  phone: string;
  summary: string;
}

type Validation =
  | { ok: true; form: MopedbilForm }
  | { ok: false; errors: Record<string, string> };

export function validateMopedbilForm(body: unknown): Validation {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { ok: false, errors: { form: "Ugyldig forespørsel." } };
  }
  const input = body as Record<string, unknown>;
  const errors: Record<string, string> = {};
  const values: Record<string, string> = {};
  const limits = { requestId: 36, name: 100, email: 254, phone: 40, summary: 15000 };
  for (const [field, limit] of Object.entries(limits)) {
    const value = input[field];
    if (typeof value !== "string" || !value.trim() || value.length > limit ||
        (field !== "summary" && SINGLE_LINE_CONTROL.test(value))) {
      errors[field] = "Feltet mangler eller er ugyldig.";
    } else {
      values[field] = value.trim();
    }
  }
  if (input.website !== undefined && (typeof input.website !== "string" || input.website !== "")) {
    errors.form = "Ugyldig forespørsel.";
  }
  if (values.requestId && !UUID_PATTERN.test(values.requestId)) errors.requestId = "Ugyldig referanse.";
  if (values.name && SINGLE_LINE_CONTROL.test(values.name)) errors.name = "Ugyldig navn.";
  if (values.email && (!EMAIL_PATTERN.test(values.email) || SINGLE_LINE_CONTROL.test(values.email))) {
    errors.email = "Oppgi en gyldig e-postadresse.";
  }
  if (values.phone && (!/^\+?[0-9 ().-]+$/.test(values.phone) ||
      values.phone.replace(/\D/g, "").length < 8 || values.phone.replace(/\D/g, "").length > 15)) {
    errors.phone = "Oppgi et gyldig telefonnummer.";
  }
  if (values.summary && MULTILINE_CONTROL.test(values.summary)) errors.summary = "Ugyldig oppsummering.";
  if (Object.keys(errors).length) return { ok: false, errors };
  return {
    ok: true,
    form: {
      requestId: values.requestId.toLowerCase(),
      name: values.name,
      email: values.email,
      phone: values.phone,
      summary: values.summary.replace(/\r\n?/g, "\n"),
    },
  };
}

// Best-effort protection within one warm server instance, not a global limit.
// Retrying the same request ID does not consume a new-request slot.
export function createRequestLimiter({
  now = Date.now,
  maxClients = 1000,
  maxRequests = 5,
  windowMs = 15 * 60 * 1000,
}: { now?: () => number; maxClients?: number; maxRequests?: number; windowMs?: number } = {}) {
  const clients = new Map<string, { expires: number; requests: Set<string> }>();
  return {
    check(client: string, requestId: string): { allowed: boolean; retryAfter: number } {
      const time = now();
      for (const [key, value] of clients) {
        if (value.expires <= time) clients.delete(key);
      }
      let bucket = clients.get(client);
      if (!bucket) {
        if (clients.size >= maxClients) clients.delete(clients.keys().next().value as string);
        bucket = { expires: time + windowMs, requests: new Set() };
        clients.set(client, bucket);
      }
      const retryAfter = Math.max(1, Math.ceil((bucket.expires - time) / 1000));
      if (!bucket.requests.has(requestId) && bucket.requests.size >= maxRequests) {
        return { allowed: false, retryAfter };
      }
      bucket.requests.add(requestId);
      return { allowed: true, retryAfter: 0 };
    },
    size() { return clients.size; },
  };
}

interface EmailPayload {
  from: string;
  to: string[];
  replyTo: string;
  subject: string;
  text: string;
}

interface Dependencies {
  getConfig: () => { apiKey?: string; fromEmail?: string };
  send: (apiKey: string, payload: EmailPayload, options: { idempotencyKey: string }) => Promise<{
    data?: { id?: string } | null;
    error?: unknown;
  }>;
  limiter?: ReturnType<typeof createRequestLimiter>;
}

function responseHeaders(request: Request) {
  const headers = new Headers({ "Cache-Control": "no-store", Vary: "Origin" });
  const origin = request.headers.get("origin");
  if (origin && ALLOWED_ORIGINS.has(origin)) headers.set("Access-Control-Allow-Origin", origin);
  return headers;
}

function json(request: Request, payload: object, status = 200, extras?: Record<string, string>) {
  const headers = responseHeaders(request);
  headers.set("Content-Type", "application/json; charset=utf-8");
  for (const [key, value] of Object.entries(extras || {})) headers.set(key, value);
  return new Response(JSON.stringify(payload), { status, headers });
}

async function readJson(request: Request): Promise<{ ok: true; body: unknown } | { ok: false; status: number }> {
  const length = request.headers.get("content-length");
  if (length && (!/^\d+$/.test(length) || Number(length) > MAX_BODY_BYTES)) return { ok: false, status: 413 };
  if (!request.body) return { ok: false, status: 400 };
  const reader = request.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let count = 0;
  let text = "";
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      count += chunk.value.byteLength;
      if (count > MAX_BODY_BYTES) {
        await reader.cancel();
        return { ok: false, status: 413 };
      }
      text += decoder.decode(chunk.value, { stream: true });
    }
    text += decoder.decode();
    return { ok: true, body: JSON.parse(text) as unknown };
  } catch {
    return { ok: false, status: 400 };
  } finally {
    reader.releaseLock();
  }
}

export function createMopedbilHandlers(dependencies: Dependencies) {
  const limiter = dependencies.limiter || createRequestLimiter();
  return {
    async GET(request: Request) {
      const origin = request.headers.get("origin");
      if (origin && !ALLOWED_ORIGINS.has(origin)) return json(request, { error: "Ugyldig avsender." }, 403);
      const { apiKey, fromEmail } = dependencies.getConfig();
      return json(request, { ready: Boolean(apiKey && fromEmail) });
    },

    async OPTIONS(request: Request) {
      if (!ALLOWED_ORIGINS.has(request.headers.get("origin") || "")) {
        return json(request, { error: "Ugyldig avsender." }, 403);
      }
      const headers = responseHeaders(request);
      headers.set("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
      headers.set("Access-Control-Allow-Headers", "Content-Type");
      return new Response(null, { status: 204, headers });
    },

    async POST(request: Request) {
      if (!ALLOWED_ORIGINS.has(request.headers.get("origin") || "")) {
        return json(request, { error: "Ugyldig avsender." }, 403);
      }
      if (request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json") {
        return json(request, { error: "Forespørselen må sendes som JSON." }, 415);
      }
      const parsed = await readJson(request);
      if (!parsed.ok) {
        return json(request, { error: parsed.status === 413 ? "Forespørselen er for stor." : "Ugyldig forespørsel." }, parsed.status);
      }
      const validated = validateMopedbilForm(parsed.body);
      if (!validated.ok) {
        return json(request, { error: "Kontroller navn, e-post, telefon og valgt bil før du sender.", errors: validated.errors }, 400);
      }
      const form = validated.form;
      const { apiKey, fromEmail } = dependencies.getConfig();
      if (!apiKey || !fromEmail) {
        return json(request, { error: "Bestillingsskjemaet er midlertidig utilgjengelig. Prøv igjen senere." }, 503);
      }
      const forwarded = request.headers.get("x-vercel-forwarded-for") || request.headers.get("x-forwarded-for") || "";
      const ip = forwarded.split(",")[0].trim();
      const client = ip.length <= 64 && /^[a-f0-9:.]+$/i.test(ip) ? ip : "unknown";
      const limit = limiter.check(client, form.requestId);
      if (!limit.allowed) {
        return json(request, { error: "Du har sendt flere forespørsler på kort tid. Vent litt før du prøver igjen." }, 429,
          { "Retry-After": String(limit.retryAfter) });
      }
      const payload: EmailPayload = {
        from: `Bare Mopedbil <${fromEmail}>`,
        to: [RECIPIENT],
        replyTo: form.email,
        subject: `Bestillingsforespørsel – Bare Mopedbil [${form.requestId}]`,
        text: [
          `Referanse: ${form.requestId}`,
          `Navn: ${form.name}`,
          `E-post: ${form.email}`,
          `Telefon: ${form.phone}`,
          "",
          "Dette er kundens uforpliktende bestillingsforespørsel. Modell, utstyr, pris og levering må bekreftes i tilbud og kontrakt.",
          "Oppsummeringen nedenfor er sendt inn av kunden og er ikke en bekreftet kjøpsavtale.",
          "",
          form.summary,
        ].join("\n"),
      };
      try {
        const result = await dependencies.send(apiKey, payload, { idempotencyKey: `bare-mopedbil/${form.requestId}` });
        if (result.error || typeof result.data?.id !== "string" || !result.data.id) {
          return json(request, { error: "Kunne ikke sende forespørselen. Opplysningene dine er beholdt. Prøv igjen." }, 502);
        }
        return json(request, { success: true, reference: form.requestId });
      } catch {
        return json(request, { error: "Kunne ikke sende forespørselen. Opplysningene dine er beholdt. Prøv igjen." }, 502);
      }
    },
  };
}
