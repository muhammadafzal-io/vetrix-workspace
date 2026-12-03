// Signed AI scribe receipts (Module 6). A secret is passed in, so no
// environment is needed.
import { describe, expect, it } from "vitest";
import type { ScribeReceipt } from "@vetrix/domain";
import { noteTextHash, signScribeReceipt, verifyScribeReceipt } from "./scribe-receipt";

const SECRET = "s".repeat(40);
const receipt: ScribeReceipt = {
  v: 1,
  draftId: "33333333-3333-4333-8333-333333333333",
  locationId: "11111111-1111-4111-8111-111111111111",
  appointmentId: "22222222-2222-4222-8222-222222222222",
  drafterId: "44444444-4444-4444-8444-444444444444",
  sources: [{ table: "visit_entries", id: "55555555-5555-4555-8555-555555555555", label: "Past note, 2026-11-10" }],
  removed: 2,
  draftHash: noteTextHash("Objective:\nEar less red."),
  issuedAt: 1_764_676_800_000,
};

describe("scribe receipt", () => {
  it("verifies what the server signed", () => {
    expect(verifyScribeReceipt(signScribeReceipt(receipt, SECRET), SECRET)).toEqual(receipt);
  });

  it("refuses a changed payload, a changed signature, another key and junk", () => {
    const token = signScribeReceipt(receipt, SECRET);
    const [payload, signature] = token.split(".");
    const forged = Buffer.from(JSON.stringify({ ...receipt, removed: 0 })).toString("base64url");
    expect(verifyScribeReceipt(`${forged}.${signature}`, SECRET)).toBeNull();
    expect(verifyScribeReceipt(`${payload}.${signature!.slice(0, -2)}AA`, SECRET)).toBeNull();
    expect(verifyScribeReceipt(token, "t".repeat(40))).toBeNull();
    expect(verifyScribeReceipt("not-a-receipt", SECRET)).toBeNull();
    expect(verifyScribeReceipt(`${token}.extra`, SECRET)).toBeNull();
  });

  it("carries no note text, only a fingerprint", () => {
    const payload = Buffer.from(signScribeReceipt(receipt, SECRET).split(".")[0]!, "base64url").toString();
    expect(payload).not.toContain("Ear less red");
  });

  it("fingerprints the same text the same way whatever the line endings", () => {
    expect(noteTextHash("Objective:\r\nEar less red.  ")).toBe(noteTextHash("Objective:\nEar less red."));
    expect(noteTextHash("Objective:\nEar less red!")).not.toBe(noteTextHash("Objective:\nEar less red."));
  });
});
