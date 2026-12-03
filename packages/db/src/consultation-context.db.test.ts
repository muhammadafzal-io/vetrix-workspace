// The AI scribe's history context against the sample clinic, inside a
// transaction that is always rolled back. A new test pet keeps other data out.
// Skipped without the development database URL (CI).
import { describe, expect, it } from "vitest";
import { Pool } from "@neondatabase/serverless";
import { NotFoundError } from "@vetrix/domain";
import { buildConsultationContext } from "./consultation-context";
import type { SqlClient } from "./sql-client";

const url = process.env.CLINIC_DATABASE_URL_DEV;
const DAY = 86_400_000;

async function withRollback(fn: (db: SqlClient, loc: string) => Promise<void>) {
  const pool = new Pool({ connectionString: url, max: 1 });
  const db = await pool.connect();
  try {
    await db.query("BEGIN");
    const loc = (await db.query<{ id: string }>(`SELECT id FROM locations ORDER BY name LIMIT 1`)).rows[0]!.id;
    await fn(db, loc);
  } finally {
    await db.query("ROLLBACK");
    db.release();
    await pool.end();
  }
}

async function setup(db: SqlClient, loc: string) {
  const one = async (sql: string, params: unknown[] = []) => (await db.query<{ id: string }>(sql, params)).rows[0]!.id;
  const clientId = await one(`SELECT client_id AS id FROM patients WHERE location_id = $1 LIMIT 1`, [loc]);
  const service = await one(`SELECT id FROM services WHERE location_id = $1 AND pack_service_id = 'wellness_exam'`, [loc]);
  const doctor = await one(`SELECT id FROM providers WHERE location_id = $1 AND role = 'dvm' LIMIT 1`, [loc]);
  const pet = () => one(`INSERT INTO patients (client_id, location_id, name, species, sex, neutered, medical_alerts) VALUES ($1, $2, 'Context Test Pet', 'dog', 'male', true, 'Test alert') RETURNING id`, [clientId, loc]);
  const visit = (patientId: string, daysAgo: number, reason: string | null = null) => {
    const start = new Date(Date.now() - daysAgo * DAY);
    return one(
      `INSERT INTO appointments (location_id, patient_id, client_id, service_id, start_at, end_at, status, booked_by, reason_text)
       VALUES ($1, $2, $3, $4, $5, $6, 'completed', 'staff', $7) RETURNING id`,
      [loc, patientId, clientId, service, start, new Date(start.getTime() + 30 * 60_000), reason],
    );
  };
  const note = (patientId: string, appointmentId: string, body: string) =>
    one(`INSERT INTO visit_entries (location_id, appointment_id, patient_id, kind, body) VALUES ($1, $2, $3, 'note', $4) RETURNING id`, [loc, appointmentId, patientId, body]);
  const rx = (patientId: string, appointmentId: string, drug: string) =>
    one(
      `INSERT INTO visit_prescriptions (location_id, appointment_id, patient_id, drug_name, dose, frequency, prescribed_by)
       VALUES ($1, $2, $3, $4, '1 tablet', 'once daily', $5) RETURNING id`,
      [loc, appointmentId, patientId, drug, doctor],
    );
  return { pet, visit, note, rx, one };
}

describe.skipIf(!url)("consultation context (AI scribe, SQL history)", { timeout: 120_000 }, () => {
  it("reads earlier visits' live records, keeps today's apart, with source ids", () =>
    withRollback(async (db, loc) => {
      const { pet, visit, note, rx, one } = await setup(db, loc);
      const petId = await pet();
      const old = await visit(petId, 60);
      const pawNote = await note(petId, old, "Itchy left fore paw, licking between toes.");
      const voided = await note(petId, old, "Wrong pet: removed.");
      await db.query(`UPDATE visit_entries SET voided_at = now(), void_reason = 'Wrong pet' WHERE id = $1`, [voided]);
      const oldRx = await rx(petId, old, "Apoquel");
      const vaccineType = await one(`SELECT id FROM vaccine_types WHERE species = 'dog' LIMIT 1`);
      const vaccine = await one(
        `INSERT INTO vaccine_records (patient_id, vaccine_id, administered_at, due_at, interval_months, administered_by)
         VALUES ($1, $2, current_date - 400, current_date - 35, 12, 'this_clinic') RETURNING id`,
        [petId, vaccineType],
      );
      await db.query(`INSERT INTO patient_weights (patient_id, weight_kg, measured_on, source) VALUES ($1, 30, current_date - 60, 'staff'), ($1, 31, current_date - 1, 'staff')`, [petId]);

      const today = await visit(petId, 0, "Licking paw again");
      const todayNote = await note(petId, today, "Paw red today.");
      // A visit after this one: not history for this visit.
      const later = await visit(petId, -7);
      await note(petId, later, "Future visit note.");

      const c = await buildConsultationContext(db, { locationId: loc, patientId: petId, appointmentId: today, transcript: "Itchy paw again" });
      expect(c.current.ownerReported?.reason).toBe("Licking paw again");
      expect(c.current.doctorDictated?.transcript).toBe("Itchy paw again");
      expect(c.current.recordedToday.entries.map((e) => e.source.id)).toEqual([todayNote]);
      expect(c.history.notes.map((n) => n.source.id)).toEqual([pawNote]); // not voided, not today's, not later
      expect(c.history.notes[0]!.why[0]).toMatch(/paw/);
      expect(c.history.prescriptions.map((p) => p.source.id)).toEqual([oldRx]);
      expect(c.history.vaccines).toEqual([expect.objectContaining({ state: "overdue", source: { table: "vaccine_records", id: vaccine } })]);
      expect(c.history.weights.trend.map((w) => w.kg)).toEqual([30, 31]);
      expect(c.patient).toMatchObject({ species: "dog", sexText: "male, neutered", medicalAlerts: "Test alert" });
    }));

  it("never includes another pet's records", () =>
    withRollback(async (db, loc) => {
      const { pet, visit, note, rx } = await setup(db, loc);
      const petId = await pet();
      const other = await pet();
      const otherVisit = await visit(other, 30);
      await note(other, otherVisit, "Other pet's note.");
      await rx(other, otherVisit, "Other pet's drug");
      const today = await visit(petId, 0);
      const c = await buildConsultationContext(db, { locationId: loc, patientId: petId, appointmentId: today });
      expect(c.history.notes).toEqual([]);
      expect(c.history.prescriptions).toEqual([]);
    }));

  it("refuses a visit of another pet, or at another location, before reading anything else", () =>
    withRollback(async (db, loc) => {
      const { pet, visit } = await setup(db, loc);
      const petId = await pet();
      const other = await pet();
      const otherVisit = await visit(other, 0);
      await expect(buildConsultationContext(db, { locationId: loc, patientId: petId, appointmentId: otherVisit })).rejects.toBeInstanceOf(NotFoundError);
      const today = await visit(petId, 0);
      await expect(
        buildConsultationContext(db, { locationId: "00000000-0000-0000-0000-000000000000", patientId: petId, appointmentId: today }),
      ).rejects.toBeInstanceOf(NotFoundError);
    }));

  it("leaves out notes older than the look-back window", () =>
    withRollback(async (db, loc) => {
      const { pet, visit, note } = await setup(db, loc);
      const petId = await pet();
      await note(petId, await visit(petId, 800), "Over two years ago."); // 24-month window
      const recent = await note(petId, await visit(petId, 100), "Recent note.");
      const c = await buildConsultationContext(db, { locationId: loc, patientId: petId, appointmentId: await visit(petId, 0) });
      expect(c.history.notes.map((n) => n.source.id)).toEqual([recent]);
    }));
});
