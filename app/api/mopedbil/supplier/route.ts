import { Resend } from "resend";
import { getContactEmailConfig } from "@/lib/contact/config";
import { createSupplierHandlers } from "@/lib/mopedbil/supplier-handler";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

const handlers = createSupplierHandlers({
  getConfig: getContactEmailConfig,
  send: (apiKey, payload, options) => new Resend(apiKey).emails.send(payload, options),
});

export const GET = handlers.GET;
export const POST = handlers.POST;
