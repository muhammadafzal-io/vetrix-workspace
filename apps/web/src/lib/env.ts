// Server-side configuration, checked once on first use. A missing or
// malformed value fails loudly at startup instead of halfway through a call.
// Never import this file from a client component.
import type { DictationMode, ScribeMode } from "@vetrix/domain";
import { z } from "zod";

const optional = z
  .string()
  .optional()
  .transform((v) => (v ? v : undefined));

/**
 * sandbox: calls and texts are simulated, saved and labelled, never sent.
 * live: real Twilio and SendGrid delivery.
 */
export const messagingModeSchema = z.enum(["sandbox", "live"]);
export type MessagingMode = z.infer<typeof messagingModeSchema>;

export const envSchema = z
  .object({
    NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
    APP_URL: z.string().url().default("http://localhost:3000"),
    LOG_LEVEL: z.enum(["debug", "info", "warn", "error"]).default("info"),
    // "staging": a test site running as production (e.g. on Vercel) that may
    // start without SendGrid. Sign-in emails (password reset) then fail with a
    // clear message instead of being sent or printed. Defaults to production,
    // so a real launch never skips email by accident.
    APP_STAGE: z.enum(["production", "staging"]).default("production"),

    // Must be set explicitly in production. Elsewhere it defaults to sandbox,
    // so real messages are only sent when someone deliberately chooses live.
    MESSAGING_MODE: messagingModeSchema.optional(),
    // Testing real sends safely (dev and staging only; ignored in production):
    // in live mode, only these emails and mobile numbers really receive client
    // messages; everything else stays simulated, as in sandbox. Comma-separated.
    MESSAGING_ALLOWLIST: optional,

    // Clinic databases are not listed here: each organization's database is
    // found through the registry (tenant_databases.database_ref).
    REGISTRY_DATABASE_URL: z.string().url(),

    // Signs session cookies. At least 32 random characters; generate with
    // `openssl rand -base64 32`. Changing it signs everyone out.
    BETTER_AUTH_SECRET: z.string().min(32, "Must be at least 32 characters"),
    // Sender for sign-in emails (verification, password reset) and client email.
    EMAIL_FROM: z.string().email().optional().or(z.literal("").transform(() => undefined)),

    TWILIO_ACCOUNT_SID: optional,
    TWILIO_AUTH_TOKEN: optional,
    // Email: Resend (preferred) or SendGrid. Either key, plus EMAIL_FROM on a
    // domain verified with that provider.
    RESEND_API_KEY: optional,
    SENDGRID_API_KEY: optional,
    // OpenAI (the AI front desk). Without a key, texts and calls are answered
    // by the scripted sandbox AI, even in live mode (so Twilio can be tested
    // before OpenAI is set up). Model names are set here, not in code, so a
    // newer model needs no release.
    OPENAI_API_KEY: optional,
    /** Text model for triage and replies, e.g. a current "mini" model. */
    OPENAI_TEXT_MODEL: optional,
    /** Realtime speech model for live calls (voice service). */
    OPENAI_REALTIME_MODEL: optional,
    // Speech-to-text for dictation on visit records. Unset: gpt-4o-transcribe.
    OPENAI_TRANSCRIBE_MODEL: optional,
    // Development only: "1" also logs what the AI returned for dictation (the
    // words). Refused in production: transcripts are clinical records.
    LOG_AI_TEXT: z.enum(["0", "1"]).optional(),
    // Sign-in page: "Call us" in the sample clinic's booking widget dials this
    // number (the clinic's Twilio number, any format).
    PUBLIC_CALL_NUMBER: optional,
    // The booking widget on the sign-in page runs against this organization
    // (slug), always in Sandbox. It must be a sample clinic: visitors create
    // sample clients and bookings there. Unset: the widget is not shown.
    PUBLIC_SANDBOX_ORG: optional,
    // The website's "Talk to us" and footer contact link (an email address).
    // Unset: those links are hidden.
    PUBLIC_CONTACT_EMAIL: optional,
    // Bearer token Cloud Scheduler sends to /api/jobs/tick. Required in production.
    JOBS_SECRET: optional,
    /** Vercel Cron sends this as "Authorization: Bearer …" (Vercel sets the name). Either secret is accepted. */
    CRON_SECRET: optional,
    // Adding clinics from the Clinics page (platform admins). Both are needed
    // to add a clinic; without them the page explains what to set.
    // NEON_API_KEY: Neon console → Account settings → API keys. Creates one
    // Neon project per clinic.
    NEON_API_KEY: optional,
    // Neon organization for clinic projects. Only needed when a personal key's
    // account has several organizations (with one, it is found automatically).
    NEON_ORG_ID: optional,
    // Encrypts each clinic's connection string in the registry (enc:v1:…).
    // 32 random bytes, base64: `openssl rand -base64 32`. Needed to open every
    // clinic added from the app, so keep a backup: losing it locks them out.
    DATABASE_SECRETS_KEY: z
      .string()
      .optional()
      .transform((v) => (v ? v : undefined))
      .refine((v) => v === undefined || Buffer.from(v, "base64").length === 32, "Must be 32 random bytes, base64 (openssl rand -base64 32)"),
    SENTRY_DSN: optional,
    // Where visit photos are stored (lib/file-store.ts). "postgres" (the
    // default, decided 30 Nov 2026): the clinic's own Neon database, table
    // stored_files. "local": a folder on this machine (development only;
    // serverless disks are wiped). "gcs": a private Google Cloud Storage bucket.
    FILE_STORAGE: z.enum(["postgres", "local", "gcs"]).optional(),
    // Dictation on visit records (lib/env.ts › dictationMode). "off": hidden.
    // "test": shown with a "test data only" banner (decided 1 Dec 2026: only
    // made-up details until the OpenAI data-processing terms are confirmed).
    // "on": after that sign-off. Unset: test in development, off in production.
    VISIT_DICTATION: z.enum(["off", "test", "on"]).optional(),
    // The AI scribe (note drafts from the pet's history), separate from
    // dictation so it can stay off while dictation is on. Same values and
    // defaults; "on" only after the OpenAI data-processing sign-off.
    AI_SCRIBE: z.enum(["off", "test", "on"]).optional(),
    GCS_BUCKET: optional,
    // A service account key (JSON), base64-encoded, with Storage Object Admin
    // on that bucket only. Not needed on Cloud Run, which uses its own account.
    GCS_CREDENTIALS_BASE64: optional,
  })
  .superRefine((env, ctx) => {
    if (!env.MESSAGING_MODE && env.NODE_ENV === "production") {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["MESSAGING_MODE"],
        message: 'Required in production: "sandbox" or "live"',
      });
    }
    // Sign-in emails (password reset, verification) are always delivered for
    // real in production, whatever MESSAGING_MODE says: without them nobody
    // could sign in. MESSAGING_MODE only governs messages to clinic clients.
    if (env.NODE_ENV === "production" && env.APP_STAGE !== "staging") {
      const why = "Required in production for sign-in emails (or set APP_STAGE=staging on a test site)";
      if (!env.RESEND_API_KEY && !env.SENDGRID_API_KEY) ctx.addIssue({ code: "custom", path: ["RESEND_API_KEY"], message: `${why}; SENDGRID_API_KEY also works` });
      if (!env.EMAIL_FROM) ctx.addIssue({ code: "custom", path: ["EMAIL_FROM"], message: why });
    }
    if (env.NODE_ENV === "production") {
      // Without it anyone could trigger the scheduled jobs.
      const secrets = [env.JOBS_SECRET, env.CRON_SECRET].filter(Boolean) as string[];
      if (secrets.length === 0 || secrets.some((x) => x.length < 32)) {
        ctx.addIssue({ code: "custom", path: ["CRON_SECRET"], message: "Required in production (CRON_SECRET on Vercel, or JOBS_SECRET): at least 32 random characters" });
      }
    }
    if (env.LOG_AI_TEXT === "1" && env.NODE_ENV === "production") {
      ctx.addIssue({ code: "custom", path: ["LOG_AI_TEXT"], message: "Development only: AI text is never logged in production" });
    }
    if (env.FILE_STORAGE === "gcs" && !env.GCS_BUCKET) {
      ctx.addIssue({ code: "custom", path: ["GCS_BUCKET"], message: "Required when FILE_STORAGE is gcs" });
    }
    if (env.FILE_STORAGE === "local" && env.NODE_ENV === "production") {
      ctx.addIssue({ code: "custom", path: ["FILE_STORAGE"], message: "local storage is for development only: use postgres or gcs in production" });
    }
    // A key without a model would fail on the first call.
    if (env.OPENAI_API_KEY && !env.OPENAI_TEXT_MODEL) {
      ctx.addIssue({ code: "custom", path: ["OPENAI_TEXT_MODEL"], message: "Set the text model to use with OPENAI_API_KEY" });
    }
    if (env.MESSAGING_MODE !== "live") return;
    // Live mode must be able to send and answer calls, otherwise they would fail silently.
    if (!env.RESEND_API_KEY && !env.SENDGRID_API_KEY) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["RESEND_API_KEY"], message: "Required when MESSAGING_MODE is live (or SENDGRID_API_KEY)" });
    }
    // Testing with MESSAGING_ALLOWLIST outside production (e.g. real emails only):
    // texting may be left unset; texts to the list then fail with a clear message.
    const testing = Boolean(env.MESSAGING_ALLOWLIST?.trim()) && (env.NODE_ENV !== "production" || env.APP_STAGE === "staging");
    for (const key of [
      ...(testing ? [] : (["TWILIO_ACCOUNT_SID", "TWILIO_AUTH_TOKEN"] as const)),
      "EMAIL_FROM",
    ] as const) {
      if (!env[key]) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: [key],
          message: "Required when MESSAGING_MODE is live",
        });
      }
    }
  })
  .transform((env) => ({ ...env, MESSAGING_MODE: env.MESSAGING_MODE ?? ("sandbox" as const) }));

export type Env = z.infer<typeof envSchema>;

export function parseEnv(source: Record<string, string | undefined>): Env {
  const result = envSchema.safeParse(source);
  if (!result.success) {
    const problems = result.error.issues
      .map((issue) => `  ${issue.path.join(".")}: ${issue.message}`)
      .join("\n");
    // Lists variable names only, never their values.
    throw new Error(`Invalid environment configuration:\n${problems}`);
  }
  return result.data;
}

/**
 * Reads only the messaging mode, for screens that show the Sandbox label.
 * Fails closed: anything other than an explicit "live" counts as sandbox.
 */
export function getMessagingMode(source: Record<string, string | undefined> = process.env): MessagingMode {
  return source.MESSAGING_MODE === "live" ? "live" : "sandbox";
}

/** Whether dictation is offered, and with the test-data banner. */
export function dictationMode(env: Pick<Env, "VISIT_DICTATION" | "NODE_ENV">): DictationMode {
  return env.VISIT_DICTATION ?? (env.NODE_ENV === "production" ? "off" : "test");
}

/** Whether the AI scribe is offered, and with the test-data banner. */
export function scribeMode(env: Pick<Env, "AI_SCRIBE" | "NODE_ENV">): ScribeMode {
  return env.AI_SCRIBE ?? (env.NODE_ENV === "production" ? "off" : "test");
}

let cached: Env | undefined;

export function getEnv(): Env {
  cached ??= parseEnv(process.env);
  return cached;
}
