import { describe, expect, it } from "vitest";
import { assembleConsultationContext, keyTerms, SCRIBE_CONTEXT, type ConsultationHistoryRows } from "./consultation-context";

const note = (id: string, visitDate: string, body: string, extra: Partial<ConsultationHistoryRows["pastNotes"][number]> = {}) => ({
  id, appointmentId: `a-${id}`, visitDate, service: "Wellness exam", category: "wellness", kind: "note" as const, body, followUpOn: null, authorName: "Dr. Test", ...extra,
});

/** A dog with three past notes (newest first), as the SQL returns them. */
function rows(over: Partial<ConsultationHistoryRows> = {}): ConsultationHistoryRows {
  return {
    visit: { appointmentId: "visit-1", date: "2026-12-01", service: "Sick visit", category: "sick", reason: "Licking her paw a lot" },
    patient: { id: "pet-1", species: "dog", breed: "Labrador", sex: "female", neutered: true, dateOfBirth: "2020-06-15", approxAgeMonths: null, medicalAlerts: "Bites when muzzled" },
    today: { entries: [], prescriptions: [], photos: [] },
    pastNotes: [
      note("n3", "2026-10-01", "Rabies vaccine given. Healthy."),
      note("n2", "2026-06-01", "Dental scale and polish.", { category: "dental", service: "Dental cleaning" }),
      note("n1", "2025-12-01", "Red, itchy paws; licking between toes. Started on chlorhexidine wipes."),
    ],
    prescriptions: [],
    vaccines: [{ id: "v1", name: "Rabies", administeredAt: "2025-10-01", dueAt: "2026-10-01", state: "overdue" }],
    prevention: [],
    weights: [
      { id: "w1", measuredOn: "2026-06-01", kg: 30 },
      { id: "w2", measuredOn: "2026-10-01", kg: 30.5 },
      { id: "w3", measuredOn: "2026-10-01", kg: 31.5 }, // re-entered the same day: the later one wins
    ],
    ...over,
  };
}

describe("consultation context: words that matter", () => {
  it("keeps meaningful words, lightly stemmed, without common words", () => {
    expect([...keyTerms("Licking her paws; itchy toes, vomited twice today")].sort()).toEqual(["itch", "lick", "paw", "toe", "twice", "vomit"]);
    expect(keyTerms("the dog was good today").size).toBe(0);
  });
});

describe("consultation context: current vs history", () => {
  it("keeps today's words, the owner's reason and past records in separate, labelled places", () => {
    const c = assembleConsultationContext(rows(), { transcript: "  Left fore paw red between toes.  " });
    expect(c.current.doctorDictated).toEqual({ transcript: "Left fore paw red between toes." });
    expect(c.current.ownerReported).toEqual({ reason: "Licking her paw a lot", source: { table: "appointments", id: "visit-1", visitId: "visit-1" } });
    expect(c.patient).toMatchObject({ species: "dog", sexText: "female, spayed", ageText: "6 years", medicalAlerts: "Bites when muzzled" });
    expect(c.history.vaccines[0]).toMatchObject({ name: "Rabies", state: "overdue", source: { table: "vaccine_records", id: "v1" } });
    // Every past note carries its source id and date.
    for (const n of c.history.notes) expect(n.source.table).toBe("visit_entries");
  });

  it("has no doctor section without a transcript, and no owner section without a reason", () => {
    const c = assembleConsultationContext(rows({ visit: { ...rows().visit, reason: "  " } }), { transcript: null });
    expect(c.current.doctorDictated).toBeNull();
    expect(c.current.ownerReported).toBeNull();
  });

  it("shows the weight trend with one weight per day, and the change", () => {
    const c = assembleConsultationContext(rows(), { transcript: null });
    expect(c.history.weights.trend).toEqual([{ date: "2026-06-01", kg: 30 }, { date: "2026-10-01", kg: 31.5 }]);
    expect(c.history.weights.changePct).toBe(5);
    expect(c.history.weights.sources.map((s) => s.id)).toEqual(["w1", "w3"]);
  });

  it("ignores weights measured after this visit", () => {
    const c = assembleConsultationContext(rows({ weights: [{ id: "w9", measuredOn: "2027-01-01", kg: 40 }] }), { transcript: null });
    expect(c.history.weights.latest).toBeNull();
  });
});

describe("consultation context: choosing past notes", () => {
  it("explains why each note was picked, and returns them in date order", () => {
    const c = assembleConsultationContext(rows(), { transcript: "Itchy paw again" });
    expect(c.history.notes.map((n) => n.source.id)).toEqual(["n1", "n2", "n3"]);
    expect(c.history.notes[0]!.why[0]).toMatch(/mentions .*paw/);
  });

  it("when over budget, keeps the relevant old note over recent unrelated ones", () => {
    const small = { ...SCRIBE_CONTEXT, maxHistoryChars: 0 };
    const fixed = assembleConsultationContext(rows({ pastNotes: [] }), { transcript: null }, small).budget.usedChars;
    // Room for about one note on top of the fixed sections.
    const limits = { ...SCRIBE_CONTEXT, maxHistoryChars: fixed + 170 };
    const c = assembleConsultationContext(rows(), { transcript: "itchy paw, licking" }, limits);
    expect(c.history.notes.map((n) => n.source.id)).toEqual(["n1"]);
    expect(c.omitted.notes).toBe(2);
    expect(c.budget.usedChars).toBeLessThanOrEqual(limits.maxHistoryChars);
  });

  it("boosts a recommendation whose follow-up falls on this visit", () => {
    const rec = note("r1", "2025-11-01", "Recheck ears in 4 weeks.", { kind: "recommendation", followUpOn: "2026-11-28" });
    const c = assembleConsultationContext(rows({ pastNotes: [...rows().pastNotes, rec] }), { transcript: null }, { ...SCRIBE_CONTEXT, maxHistoryChars: 900 });
    const picked = c.history.notes.find((n) => n.source.id === "r1");
    expect(picked?.why).toContain("follow-up due 2026-11-28");
  });

  it("cuts very long notes and marks them", () => {
    const long = note("n9", "2026-11-01", "x".repeat(SCRIBE_CONTEXT.noteCharCap + 50));
    const c = assembleConsultationContext(rows({ pastNotes: [long] }), { transcript: null });
    expect(c.history.notes[0]).toMatchObject({ truncated: true });
    expect(c.history.notes[0]!.text.length).toBe(SCRIBE_CONTEXT.noteCharCap + 1);
  });

  it("keeps a copied note once, with the other dates", () => {
    const c = assembleConsultationContext(
      rows({ pastNotes: [note("b", "2026-10-01", "Ears clean.  Recheck yearly."), note("a", "2026-04-01", "ears clean. recheck yearly.")] }),
      { transcript: null },
    );
    expect(c.history.notes).toHaveLength(1);
    expect(c.history.notes[0]).toMatchObject({ date: "2026-10-01", alsoOn: ["2026-04-01"] });
  });
});

describe("consultation context: prescriptions and today's records", () => {
  it("keeps a repeated prescription once (the latest), with the other dates", () => {
    const rx = (id: string, visitDate: string) => ({
      id, appointmentId: `a-${id}`, visitDate, drugName: "Apoquel", strength: "16 mg", dose: "1 tablet", route: "oral", frequency: "once daily", durationDays: 14, prescriberName: "Dr. Test",
    });
    const c = assembleConsultationContext(rows({ prescriptions: [rx("p2", "2026-10-01"), rx("p1", "2026-06-01")] }), { transcript: null });
    expect(c.history.prescriptions).toEqual([
      { date: "2026-10-01", text: "Apoquel · 16 mg · 1 tablet · oral · once daily · 14 days", prescriber: "Dr. Test", alsoOn: ["2026-06-01"], source: { table: "visit_prescriptions", id: "p2", visitId: "a-p2" } },
    ]);
  });

  it("lists what is already saved on this visit as today's, never as history", () => {
    const c = assembleConsultationContext(
      rows({
        today: {
          entries: [{ id: "e1", kind: "note", body: "Weighed 31 kg." }],
          prescriptions: [{ id: "rx1", drugName: "Cytopoint", strength: null, dose: "1 injection", frequency: "once" }],
          photos: [{ id: "ph1", bodyArea: "Left fore paw", caption: "Redness" }, { id: "ph2", bodyArea: null, caption: null }],
        },
      }),
      { transcript: null },
    );
    expect(c.current.recordedToday.entries).toEqual([{ kind: "note", text: "Weighed 31 kg.", source: { table: "visit_entries", id: "e1", visitId: "visit-1" } }]);
    expect(c.current.recordedToday.prescriptions[0]!.text).toBe("Cytopoint · 1 injection · once");
    expect(c.current.recordedToday.photos).toEqual([{ text: "Left fore paw: Redness", source: { table: "visit_photos", id: "ph1", visitId: "visit-1" } }]);
    expect(c.history.notes.map((n) => n.source.id)).not.toContain("e1");
  });
});
