// AI scribe, Module 3: reads one pet's history with plain SQL for the
// consultation context (ADR-T11, 2 Dec 2026: no embeddings, no vector search).
// The choosing, labelling and budget rules are in
// packages/domain/src/consultation-context.ts; building the AI prompt is a
// separate step. No new tables: this reads what the clinic already records.
//
// Security: the visit is checked first (it must belong to this location AND
// this pet). Every query is limited to the pet and location;
// vaccine_records, prevention_products and patient_weights have no
// location_id, so they are read only after that check (as patientHealthSummary
// already does). Voided records are never read. Logs carry counts only.
import {
  assembleConsultationContext,
  NotFoundError,
  SCRIBE_CONTEXT,
  trace,
  type ConsultationContext,
  type ConsultationHistoryRows,
  type VisitEntryKind,
} from "@vetrix/domain";
import { patientHealthSummary, weightHistory } from "./patient-history";
import type { SqlClient } from "./sql-client";
import { loadVisitRecord } from "./visit-records";

export interface ConsultationContextInput {
  locationId: string;
  patientId: string;
  appointmentId: string;
  /** What the doctor dictated today, if any yet. Used to rank past notes; never stored. */
  transcript?: string | null;
}

export async function buildConsultationContext(db: SqlClient, input: ConsultationContextInput): Promise<ConsultationContext> {
  const where = "db/consultation-context.ts › buildConsultationContext";
  const { locationId, patientId, appointmentId } = input;
  trace("db", where, `→ visit ${appointmentId.slice(0, 8)}, pet ${patientId.slice(0, 8)}, location ${locationId.slice(0, 8)}`);

  // 1. The single check that comes first: this visit, at this location, for this pet.
  const record = await loadVisitRecord(db, locationId, appointmentId);
  if (record.visit.patientId !== patientId) {
    trace("db", where, "✗ the visit belongs to another pet → NotFoundError (nothing else is read)");
    throw new NotFoundError("Visit", appointmentId);
  }
  const visitStart = record.visit.startAt;

  // 2. Everything else, in parallel, each limited to this pet and location.
  const [profile, visitExtra, notes, prescriptions] = await Promise.all([
    db.query<{
      id: string; species: string; breed: string | null; sex: string | null; neutered: boolean | null;
      date_of_birth: string | null; approx_age_months: number | null; medical_alerts: string | null; today: string;
    }>(
      `SELECT p.id, p.species, p.breed, p.sex, p.neutered, to_char(p.date_of_birth, 'YYYY-MM-DD') AS date_of_birth,
              p.approx_age_months, p.medical_alerts, to_char(now() AT TIME ZONE l.timezone, 'YYYY-MM-DD') AS today
       FROM patients p JOIN locations l ON l.id = p.location_id
       WHERE p.id = $1 AND p.location_id = $2`,
      [patientId, locationId],
    ),
    db.query<{ reason: string | null; category: string }>(
      `SELECT a.reason_text AS reason, s.category
       FROM appointments a JOIN services s ON s.id = a.service_id
       WHERE a.id = $1 AND a.location_id = $2 AND a.patient_id = $3`,
      [appointmentId, locationId, patientId],
    ),
    // Live notes of the pet's earlier visits: visits before this one, in the
    // look-back window, the newest `maxVisits` that have notes.
    db.query<{
      id: string; appointment_id: string; visit_date: string; service: string; category: string; kind: VisitEntryKind;
      body: string; follow_up_on: string | null; author_name: string | null;
    }>(
      `WITH v AS (
         SELECT a.id, a.start_at, a.service_id FROM appointments a
         WHERE a.patient_id = $1 AND a.location_id = $2 AND a.id <> $3
           AND a.start_at < $4 AND a.start_at >= $4::timestamptz - make_interval(months => $5)
           AND EXISTS (SELECT 1 FROM visit_entries e WHERE e.appointment_id = a.id AND e.voided_at IS NULL)
         ORDER BY a.start_at DESC LIMIT $6)
       SELECT e.id, e.appointment_id, to_char(v.start_at AT TIME ZONE l.timezone, 'YYYY-MM-DD') AS visit_date,
              s.name AS service, s.category, e.kind, e.body, to_char(e.follow_up_on, 'YYYY-MM-DD') AS follow_up_on,
              su.display_name AS author_name
       FROM v JOIN visit_entries e ON e.appointment_id = v.id
       JOIN services s ON s.id = v.service_id
       JOIN locations l ON l.id = e.location_id
       LEFT JOIN staff_users su ON su.id = e.author_id
       WHERE e.patient_id = $1 AND e.location_id = $2 AND e.voided_at IS NULL
       ORDER BY v.start_at DESC, e.created_at DESC
       LIMIT 200`,
      [patientId, locationId, appointmentId, visitStart, SCRIBE_CONTEXT.noteLookbackMonths, SCRIBE_CONTEXT.maxVisits],
    ),
    // Live prescriptions of earlier visits in the last 12 months.
    db.query<{
      id: string; appointment_id: string; visit_date: string; drug_name: string; strength: string | null; dose: string; route: string | null;
      frequency: string; duration_days: number | null; prescriber_name: string;
    }>(
      `SELECT r.id, r.appointment_id, to_char(a.start_at AT TIME ZONE l.timezone, 'YYYY-MM-DD') AS visit_date, r.drug_name, r.strength, r.dose,
              r.route, r.frequency, r.duration_days, pr.display_name AS prescriber_name
       FROM visit_prescriptions r
       JOIN appointments a ON a.id = r.appointment_id
       JOIN locations l ON l.id = r.location_id
       JOIN providers pr ON pr.id = r.prescribed_by
       WHERE r.patient_id = $1 AND r.location_id = $2 AND r.voided_at IS NULL AND r.appointment_id <> $3
         AND a.start_at < $4 AND a.start_at >= $4::timestamptz - make_interval(months => $5)
       ORDER BY a.start_at DESC, r.created_at DESC
       LIMIT 50`,
      [patientId, locationId, appointmentId, visitStart, SCRIBE_CONTEXT.rxLookbackMonths],
    ),
  ]);
  const p = profile.rows[0];
  const extra = visitExtra.rows[0];
  if (!p || !extra) throw new NotFoundError("Patient", patientId);

  // 3. Existing reads, reused: vaccines and prevention (with due states), weights.
  const [summary, weights] = await Promise.all([
    patientHealthSummary(db, locationId, patientId, p.today),
    weightHistory(db, locationId, patientId),
  ]);
  trace(
    "db",
    where,
    `← read: ${notes.rows.length} past notes, ${prescriptions.rows.length} prescriptions, ${summary.vaccines.length} vaccines, ${weights.length} weights; today ${record.entries.length} entries, ${record.prescriptions.length} prescriptions, ${record.photos.length} photos`,
  );

  const rows: ConsultationHistoryRows = {
    visit: { appointmentId, date: record.visit.visitDate, service: record.visit.service, category: extra.category, reason: extra.reason },
    patient: {
      id: p.id, species: p.species, breed: p.breed, sex: p.sex, neutered: p.neutered,
      dateOfBirth: p.date_of_birth, approxAgeMonths: p.approx_age_months, medicalAlerts: p.medical_alerts,
    },
    today: {
      entries: record.entries.map((e) => ({ id: e.id, kind: e.kind, body: e.body })),
      prescriptions: record.prescriptions.map((r) => ({ id: r.id, drugName: r.drugName, strength: r.strength, dose: r.dose, frequency: r.frequency })),
      photos: record.photos.map((ph) => ({ id: ph.id, bodyArea: ph.bodyArea, caption: ph.caption })),
    },
    pastNotes: notes.rows.map((n) => ({
      id: n.id, appointmentId: n.appointment_id, visitDate: n.visit_date, service: n.service, category: n.category,
      kind: n.kind, body: n.body, followUpOn: n.follow_up_on, authorName: n.author_name,
    })),
    prescriptions: prescriptions.rows.map((r) => ({
      id: r.id, appointmentId: r.appointment_id, visitDate: r.visit_date, drugName: r.drug_name, strength: r.strength, dose: r.dose, route: r.route,
      frequency: r.frequency, durationDays: r.duration_days, prescriberName: r.prescriber_name,
    })),
    vaccines: summary.vaccines,
    prevention: summary.prevention,
    weights: weights.map((w) => ({ id: w.id, measuredOn: w.measuredOn, kg: w.kg })),
  };
  return assembleConsultationContext(rows, { transcript: input.transcript ?? null });
}
