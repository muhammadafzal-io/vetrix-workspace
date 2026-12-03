import { describe, expect, it } from "vitest";
import { assembleConsultationContext, type ConsultationHistoryRows } from "./consultation-context";
import { ForbiddenError, ValidationError } from "./errors";
import {
  acceptScribeDraft, buildScribePrompt, canApproveScribeDraft, scribeApprovalBlocked, checkScribeApproval, checkScribeLine, composeApprovedNote,
  draftNoteText, normalizeNoteText, parseScribeReceipt, sandboxScribeDraft, SCRIBE_RECEIPT_MAX_AGE_MS, scribeDraftSources,
  scribeItems, scribeSectionTexts, withoutNames, type ScribeReceipt,
} from "./scribe-draft";

function rows(): ConsultationHistoryRows {
  return {
    visit: { appointmentId: "visit-1", date: "2026-12-01", service: "Sick visit", category: "sick", reason: "Shaking her head, Bella scratches her ear" },
    patient: { id: "pet-1", species: "dog", breed: "Labrador", sex: "female", neutered: true, dateOfBirth: "2020-06-15", approxAgeMonths: null, medicalAlerts: null },
    today: { entries: [], prescriptions: [], photos: [{ id: "ph1", bodyArea: "Left ear", caption: "Redness" }] },
    pastNotes: [
      {
        id: "n1", appointmentId: "a1", visitDate: "2026-11-10", service: "Sick visit", category: "sick", kind: "note",
        body: "Otitis externa left ear. Surolan 5 drops twice daily for 7 days.", followUpOn: null, authorName: "Dr. Secret",
      },
    ],
    prescriptions: [
      { id: "p1", appointmentId: "a1", visitDate: "2026-11-10", drugName: "Surolan", strength: null, dose: "5 drops", route: "otic", frequency: "twice daily", durationDays: 7, prescriberName: "Dr. Secret" },
    ],
    vaccines: [],
    prevention: [],
    weights: [{ id: "w1", measuredOn: "2026-11-10", kg: 30 }],
  };
}

const DICTATION = "Owner says Bella still shakes her head. Left ear canal less red, no discharge. Ears look better, continue the drops. Recheck in 2 weeks.";
const items = () => scribeItems(assembleConsultationContext(rows(), { transcript: DICTATION }), { pet: "Bella", owner: "Muhammad Afzal (Test)" });

describe("scribe draft: what the AI sees", () => {
  it("gives every item a key, and never sends names", () => {
    const list = items();
    expect(list.map((i) => i.key)).toEqual(["D", "O", "T1", "P", "H1", "H2", "H3"]);
    const prompt = buildScribePrompt(list);
    expect(prompt.user).not.toMatch(/Bella|Muhammad|Afzal|Secret/);
    expect(prompt.user).toContain("[D] Dictation: Owner says the pet still shakes");
    expect(prompt.user).toContain("Past records (background only: NOT findings from today)");
  });

  it("swaps whole-word names only", () => {
    expect(withoutNames("Max ate; Maxwell did not", { pet: "Max" })).toBe("the pet ate; Maxwell did not");
  });
});

describe("scribe draft: each line is checked against what it cites", () => {
  it("refuses a plan that continues a past medicine the doctor did not name", () => {
    const list = items();
    // The check question: "continue the drops" must not become "continue Surolan 5 drops twice daily".
    expect(checkScribeLine({ section: "plan", text: "Continue Surolan 5 drops twice daily.", sources: ["D"] }, list)).toBe("adds_something");
    expect(checkScribeLine({ section: "plan", text: "Continue Surolan drops.", sources: ["D"] }, list)).toBe("past_medicine");
    expect(checkScribeLine({ section: "plan", text: "Continue the drops. Recheck in 2 weeks.", sources: ["D"] }, list)).toBeNull();
  });

  it("keeps Assessment and Plan to the doctor's words only", () => {
    const list = items();
    expect(checkScribeLine({ section: "assessment", text: "Otitis externa.", sources: ["H1"] }, list)).toBe("source_not_allowed");
    expect(checkScribeLine({ section: "assessment", text: "Ears look better.", sources: ["D"] }, list)).toBeNull();
    expect(checkScribeLine({ section: "assessment", text: "Likely otitis externa.", sources: ["D"] }, list)).toBe("adds_something");
  });

  it("keeps past facts out of today's sections, and today's words out of history", () => {
    const list = items();
    expect(checkScribeLine({ section: "objective", text: "Weight 30 kg.", sources: ["H3"] }, list)).toBe("source_not_allowed");
    expect(checkScribeLine({ section: "history", text: "Ears look better.", sources: ["D"] }, list)).toBe("source_not_allowed");
    expect(checkScribeLine({ section: "history", text: "Treated for otitis externa on 10 Nov 2026.", sources: ["H1"] }, list)).toBeNull();
  });

  it("refuses lines without sources, or with made-up ones", () => {
    const list = items();
    expect(checkScribeLine({ section: "objective", text: "No discharge.", sources: [] }, list)).toBe("no_source");
    expect(checkScribeLine({ section: "objective", text: "No discharge.", sources: ["H9"] }, list)).toBe("unknown_source");
    expect(checkScribeLine({ section: "objective", text: "No discharge.", sources: ["[D]"] }, list)).toBeNull();
  });
});

describe("scribe draft: the answer as a whole", () => {
  it("keeps the good lines with their sources, and counts the removed ones", () => {
    const r = acceptScribeDraft(items(), {
      lines: [
        { section: "subjective", text: "Still shaking her head.", sources: ["D", "O"] },
        { section: "objective", text: "Left ear canal less red, no discharge.", sources: ["D", "T1"] },
        { section: "plan", text: "Continue Surolan 5 drops twice daily.", sources: ["D"] },
        { section: "plan", text: "Continue the drops; recheck in 2 weeks.", sources: ["D"] },
        { section: "history", text: "Surolan prescribed on 10 Nov 2026.", sources: ["H2"] },
        { section: "made_up", text: "x", sources: ["D"] },
      ],
    });
    expect(r?.draft.removed).toBe(2);
    expect(r?.draft.sections.plan.map((l) => l.text)).toEqual(["Continue the drops; recheck in 2 weeks."]);
    expect(r?.draft.sections.objective[0]!.sources.map((s) => s.key)).toEqual(["D", "T1"]);
    expect(r?.draft.sections.history[0]!.sources[0]).toMatchObject({ label: "Past prescription, 2026-11-10", source: { table: "visit_prescriptions", id: "p1" } });
  });

  it("returns nothing when no line passes or the answer has the wrong shape", () => {
    expect(acceptScribeDraft(items(), { lines: [{ section: "plan", text: "Give 10 mg.", sources: ["D"] }] })).toBeNull();
    expect(acceptScribeDraft(items(), "nonsense")).toBeNull();
  });
});

describe("scribe draft: sandbox", () => {
  it("shows the doctor's words unsorted and the history as it is", () => {
    const d = sandboxScribeDraft(items());
    expect(d.sections.unsorted[0]!.text).toContain("Ears look better");
    expect(d.sections.assessment).toEqual([]);
    expect(d.sections.plan).toEqual([]);
    expect(d.sections.history.length).toBe(4);
  });
});

describe("scribe draft: the doctor approves (Module 5)", () => {
  it("only people who may prescribe approve", () => {
    expect(canApproveScribeDraft(new Set(["records.write", "records.prescribe"]), true)).toBe(true);
    // Phase 2: an owner who is not linked to a doctor profile may not approve.
    expect(canApproveScribeDraft(new Set(["records.write", "records.prescribe"]), false)).toBe(false);
    expect(canApproveScribeDraft(new Set(["records.write"]), true)).toBe(false);
    expect(scribeApprovalBlocked(new Set(["records.prescribe"]), false)).toMatch(/Team page/);
    expect(scribeApprovalBlocked(new Set(["records.prescribe"]), true)).toBeNull();
  });

  it("composes the edited sections in SOAP order, leaving out empty ones and history", () => {
    const r = acceptScribeDraft(items(), {
      lines: [
        { section: "plan", text: "Continue the drops.", sources: ["D"] },
        { section: "objective", text: "Left ear canal less red.", sources: ["D"] },
        { section: "history", text: "Surolan prescribed on 10 Nov 2026.", sources: ["H2"] },
      ],
    })!;
    const texts = scribeSectionTexts(r.draft);
    expect(texts).toMatchObject({ objective: "Left ear canal less red.", plan: "Continue the drops.", subjective: "" });
    expect(composeApprovedNote({ ...texts, assessment: "  Improving.  " })).toBe("Objective:\nLeft ear canal less red.\n\nAssessment:\nImproving.\n\nPlan:\nContinue the drops.");
    expect(composeApprovedNote({ subjective: "  " })).toBe("");
  });

  it("on save: ignores ordinary notes, and refuses a non-doctor even with a good receipt", () => {
    const base = { canApprove: true, locationId: LOC, appointmentId: VISIT, kind: "note", bodyHash: HASH, now: NOW };
    expect(checkScribeApproval({ ...base, receipt: undefined })).toBeNull();
    expect(() => checkScribeApproval({ ...base, receipt: receipt(), canApprove: false })).toThrow(ForbiddenError);
  });
});

const LOC = "11111111-1111-4111-8111-111111111111";
const VISIT = "22222222-2222-4222-8222-222222222222";
const HASH = "a".repeat(64);
const NOW = Date.parse("2026-12-02T12:00:00Z");
const receipt = (over: Partial<ScribeReceipt> = {}): ScribeReceipt => ({
  v: 1, draftId: "33333333-3333-4333-8333-333333333333", locationId: LOC, appointmentId: VISIT, drafterId: "44444444-4444-4444-8444-444444444444",
  sources: [{ table: "visit_entries", id: "55555555-5555-4555-8555-555555555555", label: "Past note, 2026-11-10" }],
  removed: 1, draftHash: HASH, issuedAt: NOW - 60_000, ...over,
});

describe("scribe draft: provenance from the signed receipt (Module 6)", () => {
  const base = { canApprove: true, locationId: LOC, appointmentId: VISIT, kind: "note", bodyHash: HASH, now: NOW };

  it("takes origin, sources and lines removed from the receipt; edited from the fingerprint", () => {
    expect(checkScribeApproval({ ...base, receipt: receipt() })).toEqual({
      draftId: receipt().draftId, sources: receipt().sources, edited: false, removed: 1,
    });
    expect(checkScribeApproval({ ...base, receipt: receipt(), bodyHash: "b".repeat(64) })?.edited).toBe(true);
  });

  it("refuses a receipt that failed its signature, is for another visit, is too old, or a recommendation", () => {
    expect(() => checkScribeApproval({ ...base, receipt: null })).toThrow(/could not be verified/);
    expect(() => checkScribeApproval({ ...base, receipt: receipt({ appointmentId: LOC }) })).toThrow(/another visit/);
    expect(() => checkScribeApproval({ ...base, receipt: receipt({ issuedAt: NOW - SCRIBE_RECEIPT_MAX_AGE_MS - 1 }) })).toThrow(/expired/);
    expect(() => checkScribeApproval({ ...base, receipt: receipt(), kind: "recommendation" })).toThrow(ValidationError);
  });

  it("checks the receipt's shape after the signature", () => {
    expect(parseScribeReceipt(receipt())).not.toBeNull();
    expect(parseScribeReceipt({ ...receipt(), removed: 99 })).toBeNull();
    expect(parseScribeReceipt({ ...receipt(), sources: [{ table: "staff_users", id: LOC, label: "x" }] })).toBeNull();
    expect(parseScribeReceipt({ ...receipt(), draftHash: "nope" })).toBeNull();
  });

  it("lists each cited record once, never today's words; the draft text matches what Approve puts in the box", () => {
    const r = acceptScribeDraft(items(), {
      lines: [
        { section: "objective", text: "Left ear canal less red.", sources: ["D", "T1"] },
        { section: "history", text: "Surolan prescribed on 10 Nov 2026.", sources: ["H2"] },
        { section: "history", text: "Surolan 5 drops on 10 Nov 2026.", sources: ["H2"] },
      ],
    })!;
    expect(scribeDraftSources(r.draft).map((x) => x.table)).toEqual(["visit_photos", "visit_prescriptions"]);
    expect(draftNoteText(r.draft)).toBe(normalizeNoteText(composeApprovedNote(scribeSectionTexts(r.draft))));
    expect(normalizeNoteText("a\r\nb  ")).toBe("a\nb");
  });
});

describe("scribe draft: phase 2 (why lines were removed, links to the source visit)", () => {
  it("counts why lines were removed, and asks the model to keep units as said", () => {
    const r = acceptScribeDraft(items(), {
      lines: [
        { section: "plan", text: "Recheck in 14 days.", sources: ["D"] },
        { section: "plan", text: "Continue Surolan drops.", sources: ["D"] },
        { section: "objective", text: "Left ear canal less red.", sources: ["D"] },
      ],
    })!;
    expect(r.draft.removedWhy).toEqual({ adds_something: 1, past_medicine: 1 });
    expect(buildScribePrompt(items()).system).toContain("'2 weeks' stays '2 weeks', never '14 days'");
    // Option 1 (3 Dec 2026): no speaker labels, so "Owner says…" stays under Subjective.
    expect(buildScribePrompt(items()).system).toMatch(/'Owner says…'.*only in subjective, never in assessment or plan/);
  });

  it("keeps the visit each cited record belongs to, and refuses a malformed one in a receipt", () => {
    const r = acceptScribeDraft(items(), { lines: [{ section: "history", text: "Seen on 10 Nov 2026.", sources: ["H1"] }] })!;
    expect(scribeDraftSources(r.draft)).toEqual([{ table: "visit_entries", id: "n1", label: "Past note, 2026-11-10", visitId: "a1" }]);
    expect(parseScribeReceipt({ ...receipt(), sources: [{ ...receipt().sources[0]!, visitId: "not-a-uuid" }] })).toBeNull();
    expect(parseScribeReceipt({ ...receipt(), sources: [{ ...receipt().sources[0]!, visitId: VISIT }] })).not.toBeNull();
  });
});
