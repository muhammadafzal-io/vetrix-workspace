// Signed receipts for AI scribe drafts (Module 6, ADR-T13, 2 Dec 2026).
//
// A receipt is "<payload>.<signature>", both base64url. The signature is an
// HMAC-SHA256 of the payload with a key only the server knows, derived from
// BETTER_AUTH_SECRET (no new secret to manage). Changing one character of the
// payload makes the signature wrong, so the page can carry the receipt but
// cannot alter it. The payload holds ids, counts and a fingerprint: no note
// text and no names.
import "server-only";
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { normalizeNoteText, parseScribeReceipt, type ScribeReceipt } from "@vetrix/domain";
import { getEnv } from "./env";

/** A key for this one purpose, so a receipt signature is useless anywhere else. */
function receiptKey(secret = getEnv().BETTER_AUTH_SECRET): Buffer {
  return createHmac("sha256", secret).update("vetrix-scribe-receipt-v1").digest();
}

/** SHA-256 (hex) of a note text, normalised (line endings, outer spaces). */
export function noteTextHash(text: string): string {
  return createHash("sha256").update(normalizeNoteText(text), "utf8").digest("hex");
}

export function signScribeReceipt(receipt: ScribeReceipt, secret?: string): string {
  const payload = Buffer.from(JSON.stringify(receipt), "utf8").toString("base64url");
  const signature = createHmac("sha256", receiptKey(secret)).update(payload).digest("base64url");
  return `${payload}.${signature}`;
}

/** The receipt when the signature and shape are right; null otherwise. */
export function verifyScribeReceipt(token: string, secret?: string): ScribeReceipt | null {
  if (token.length > 20_000) return null;
  const [payload, signature, extra] = token.split(".");
  if (!payload || !signature || extra !== undefined) return null;
  const expected = createHmac("sha256", receiptKey(secret)).update(payload).digest();
  const given = Buffer.from(signature, "base64url");
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  try {
    return parseScribeReceipt(JSON.parse(Buffer.from(payload, "base64url").toString("utf8")));
  } catch {
    return null;
  }
}
