import { Resend } from "resend";
import { getContactEmailConfig } from "@/lib/contact/config";
import { createMopedbilHandlers } from "@/lib/mopedbil/handler";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 15;

const handlers = createMopedbilHandlers({
  getConfig: getContactEmailConfig,
  send: (apiKey, payload, options) => new Resend(apiKey).emails.send(payload, options),
});

export const GET = handlers.GET;
export const OPTIONS = handlers.OPTIONS;
export const POST = handlers.POST;
