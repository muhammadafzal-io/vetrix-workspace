// Scheduler endpoint: Vercel Cron calls this every minute (GET, vercel.json)
// with "Authorization: Bearer <CRON_SECRET>"; any other scheduler may POST
// with JOBS_SECRET. For every clinic and location it
// runs whatever is due (daily reminders, the 7 PM fasting check, the 8 PM
// no-reply tasks). Each job claims its day first, so repeats are harmless.
import { timingSafeEqual } from "node:crypto";
import { aiPersonaName, listTenantDatabases, messagingSettings, queuedMessages, runDueJobs, withTransaction } from "@vetrix/db/runtime";
import { formatPhone, isQuietHours, localParts } from "@vetrix/domain";
import { bookingLinkBase } from "@/lib/booking-link";
import { getEnv, getMessagingMode } from "@/lib/env";
import { logger } from "@/lib/logger";
import { deliverQueued } from "@/lib/outbound";
import { tenancy } from "@/lib/tenancy";

export const dynamic = "force-dynamic";
// Every clinic and location runs in one call; allow up to 5 minutes (Vercel Pro).
export const maxDuration = 300;

function authorised(request: Request): boolean {
  const env = getEnv();
  const secrets = [env.JOBS_SECRET, env.CRON_SECRET].filter((x): x is string => Boolean(x));
  if (secrets.length === 0) return env.NODE_ENV !== "production"; // local development only
  const given = Buffer.from(request.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ?? "");
  return secrets.some((secret) => {
    const want = Buffer.from(secret);
    return given.length === want.length && timingSafeEqual(given, want);
  });
}

const phone = (p: string | null) => {
  if (!p) return "the clinic";
  try {
    return formatPhone(p.startsWith("+") ? p : `+1${p.replace(/\D/g, "")}`);
  } catch {
    return p;
  }
};

export async function POST(request: Request) {
  if (!authorised(request)) return new Response("Unauthorized", { status: 401 });
  const sandbox = getMessagingMode() === "sandbox";
  const t = tenancy();
  const now = Date.now();
  const report: { organization: string; location: string; ran: string[]; error?: string }[] = [];
  for (const tenant of await listTenantDatabases(t.registry)) {
    if (tenant.status !== "active") continue;
    try {
      const { pool } = await t.clinicPool(tenant.organization_id);
      const { rows: locations } = await pool.query<{ id: string; name: string; main_phone: string | null; widget_enabled: boolean }>(
        `SELECT id, name, main_phone, widget_enabled FROM locations WHERE status <> 'closed' ORDER BY name`,
      );
      for (const loc of locations) {
        try {
          const aiName = await aiPersonaName(pool, loc.id);
          const appUrl = getEnv().APP_URL.replace(/\/$/, "");
          const values = {
            clinicName: loc.name,
            aiName,
            clinicPhone: phone(loc.main_phone),
            bookingLink: "reply to this text",
            bookingLinkBase: bookingLinkBase(tenant.organization_slug),
            // Campaigns link to the clinic's booking page when it is switched on.
            campaigns: { bookingUrl: loc.widget_enabled ? `${appUrl}/w/${tenant.organization_slug}` : null, unsubscribeBase: `${appUrl}/u/${tenant.organization_slug}` },
          };
          const r = await withTransaction(pool, (tx) => runDueJobs(tx, { locationId: loc.id, now, sandbox, values }));
          // Live: send everything queued at this location that is ready (this
          // run's messages, waitlist offers, replies, retries whose wait is over).
          // In quiet hours, retried texts wait for the morning.
          if (!sandbox) {
            const ms = await messagingSettings(pool, loc.id);
            const quietHours = isQuietHours(localParts(now, ms.timezone).minutes, ms.quietStart, ms.quietEnd);
            await deliverQueued({ clinic: pool, organizationId: tenant.organization_id, locationId: loc.id, clinicName: loc.name, messages: await queuedMessages(pool, loc.id, 100, { quietHours }) });
          }
          report.push({ organization: tenant.organization_slug, location: loc.name, ran: r.ran });
        } catch (error) {
          logger.error("scheduled jobs failed for a location", { error, organization: tenant.organization_slug });
          report.push({ organization: tenant.organization_slug, location: loc.name, ran: [], error: "failed" });
        }
      }
    } catch (error) {
      logger.error("scheduled jobs: clinic unavailable", { error, organization: tenant.organization_slug });
      report.push({ organization: tenant.organization_slug, location: "*", ran: [], error: "clinic unavailable" });
    }
  }
  return Response.json({ ok: true, sandbox, report });
}

/** Vercel Cron calls with GET. */
export const GET = POST;
