"use server";

// Server actions for the schedule: find a pet, list free times, book, cancel
// and reschedule. Each checks the person's permission at the active location.
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import {
  checkEligibility,
  dateRange,
  findSlots,
  staffGap,
  ForbiddenError,
  localParts,
  offerTwo,
  ValidationError,
  type Permission,
} from "@vetrix/domain";
import {
  bookAppointment,
  cancelAppointment,
  completeVisit,
  getAppointment,
  loadPatientForBooking,
  loadSchedulingData,
  loadService,
  rescheduleAppointment,
  searchPatients,
  setVisitStatus,
  withTransaction,
  type Actor,
} from "@vetrix/db/runtime";
import { formValues, toActionError, type ActionResult } from "@/lib/action-result";
import { clinicToday } from "@/lib/clinic-date";
import { requireShell } from "@/lib/session";
import { offerFreedTime } from "@/features/waitlist/offer";

async function allowed(permission: Permission) {
  const shell = await requireShell();
  if (!shell.permissions.has(permission)) throw new ForbiddenError();
  const actor: Actor = { type: "staff", id: shell.access.staffUserId };
  return { shell, actor };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
function uuid(v: unknown, what: string): string {
  if (typeof v !== "string" || !UUID.test(v)) throw new ValidationError(`Choose a ${what}.`);
  return v;
}

export interface PetOption {
  id: string;
  name: string;
  species: string;
  breed: string | null;
  owner: string;
}

export async function findPetsAction(q: string): Promise<PetOption[]> {
  const { shell } = await allowed("schedule.manage");
  if (q.trim().length < 2) return [];
  const { rows } = await searchPatients(shell.clinic, shell.location.id, { q, limit: 8 });
  return rows.map((p) => ({ id: p.id, name: p.name, species: p.species, breed: p.breed, owner: p.owner_name }));
}

export interface SlotOption {
  start: number;
  end: number;
  providerId: string;
  providerName: string;
  roomName: string | null;
}

export type SlotsResult =
  | { ok: true; slots: SlotOption[]; suggested: number[]; warnings: string[]; blocked: string | null }
  | { ok: false; error: string };

/** Free times for a pet and service on one clinic date (optionally with one provider). */
export async function slotsAction(input: {
  patientId: string;
  serviceId: string;
  date: string;
  providerId?: string;
  /** When moving a visit, its own current time counts as free. */
  rescheduleId?: string;
}): Promise<SlotsResult> {
  try {
    const { shell } = await allowed("schedule.manage");
    if (!ISO_DATE.test(input.date)) throw new ValidationError("Choose a day.");
    const loc = shell.location.id;
    const [service, patient, data] = await Promise.all([
      loadService(shell.clinic, loc, uuid(input.serviceId, "service")),
      loadPatientForBooking(shell.clinic, loc, uuid(input.patientId, "pet")),
      loadSchedulingData(shell.clinic, loc, input.date, 1, {
        excludeAppointmentId: input.rescheduleId && UUID.test(input.rescheduleId) ? input.rescheduleId : undefined,
      }),
    ]);
    const today = clinicToday(shell.location.timezone);
    const eligibility = checkEligibility(service, patient, today);
    const warnings = eligibility.warnings.map((w) => w.message);
    if (eligibility.blocking.length > 0) return { ok: true, slots: [], suggested: [], warnings, blocked: eligibility.blocking[0]!.message };
    const providerId = input.providerId && UUID.test(input.providerId) ? input.providerId : undefined;
    // Setup problems (no one with the skill, wrong person chosen) are not "fully booked".
    const gap = staffGap(data, { service, patient, providerId });
    if (gap) return { ok: true, slots: [], suggested: [], warnings, blocked: gap };
    const slots = findSlots(data, {
      service,
      patient,
      dates: [input.date],
      notBefore: Date.now() + 5 * 60_000,
      providerId,
      limit: 200,
    });
    const names = new Map(data.providers.map((p) => [p.id, p.name]));
    const rooms = new Map(data.rooms.map((r) => [r.id, r.name]));
    return {
      ok: true,
      slots: slots.map((s) => ({ start: s.start, end: s.end, providerId: s.providerId, providerName: names.get(s.providerId) ?? "", roomName: s.roomId ? (rooms.get(s.roomId) ?? null) : null })),
      suggested: offerTwo(slots, shell.location.timezone).map((s) => s.start),
      warnings,
      blocked: null,
    };
  } catch (error) {
    const r = toActionError(error);
    return { ok: false, error: r.ok ? "Something went wrong." : r.error };
  }
}

/** The next days with at least one free time, for quick picking. */
/** The next days with a free time (up to 6 in three weeks), or why there can be none. */
export async function nextOpenDaysAction(input: { patientId: string; serviceId: string; from: string }): Promise<{ days: string[]; blocked: string | null }> {
  const { shell } = await allowed("schedule.manage");
  if (!ISO_DATE.test(input.from)) return { days: [], blocked: null };
  const loc = shell.location.id;
  const [service, patient, data] = await Promise.all([
    loadService(shell.clinic, loc, uuid(input.serviceId, "service")),
    loadPatientForBooking(shell.clinic, loc, uuid(input.patientId, "pet")),
    loadSchedulingData(shell.clinic, loc, input.from, 21),
  ]);
  const blocking = checkEligibility(service, patient, clinicToday(shell.location.timezone)).blocking[0]?.message ?? staffGap(data, { service, patient });
  if (blocking) return { days: [], blocked: blocking };
  const days = new Set<string>();
  for (const date of dateRange(input.from, 21)) {
    if (findSlots(data, { service, patient, dates: [date], notBefore: Date.now() + 5 * 60_000, limit: 1 }).length > 0) days.add(date);
    if (days.size >= 6) break;
  }
  return { days: [...days], blocked: null };
}

export async function bookAction(_: ActionResult | null, f: FormData): Promise<ActionResult> {
  let date: string;
  let id: string;
  let moved = false;
  try {
    const { shell, actor } = await allowed("schedule.manage");
    const start = Number(f.get("start"));
    if (!Number.isFinite(start)) throw new ValidationError("Choose a time.");
    const reschedule = f.get("rescheduleId");
    moved = Boolean(reschedule);
    const today = clinicToday(shell.location.timezone);
    const providerId = typeof f.get("providerId") === "string" && UUID.test(String(f.get("providerId"))) ? String(f.get("providerId")) : null;
    const result = await withTransaction(shell.clinic, (tx) =>
      reschedule
        ? rescheduleAppointment(tx, { locationId: shell.location.id, appointmentId: uuid(reschedule, "visit"), start, providerId, actor, today })
        : bookAppointment(tx, {
            locationId: shell.location.id,
            patientId: uuid(f.get("patientId"), "pet"),
            serviceId: uuid(f.get("serviceId"), "service"),
            start,
            providerId,
            bookedBy: "staff",
            actor,
            reasonText: String(f.get("reason") ?? "").trim() || null,
            notesForStaff: String(f.get("notes") ?? "").trim() || null,
            today,
          }),
    );
    date = localParts(result.slot.start, shell.location.timezone).date;
    id = result.appointmentId;
    if (reschedule) await offerFreedTime(shell, String(reschedule));
  } catch (error) {
    return toActionError(error);
  }
  revalidatePath("/schedule");
  revalidatePath("/overview");
  redirect(`/schedule?date=${date}&visit=${id}&${moved ? "moved" : "booked"}=1`);
}

/** Check-in or no-show from the visit panel. A no-show starts the no-show follow-up on the next reminder run. */
export async function visitStatusAction(
  appointmentId: string,
  date: string,
  // Bound per button; the form's state and fields are not needed.
  to: "checked_in" | "no_show",
): Promise<ActionResult> {
  let patientId: string;
  try {
    const { shell, actor } = await allowed("schedule.manage");
    if (to !== "checked_in" && to !== "no_show") throw new ValidationError("Choose a status.");
    const id = uuid(appointmentId, "visit");
    patientId = await withTransaction(shell.clinic, async (tx) => {
      await setVisitStatus(tx, { locationId: shell.location.id, appointmentId: id, to, actor, now: new Date() });
      return (await getAppointment(tx, shell.location.id, id)).patient_id;
    });
  } catch (error) {
    return toActionError(error);
  }
  revalidatePath("/schedule");
  revalidatePath("/overview");
  revalidatePath(`/patients/${patientId}`);
  redirect(`/schedule?date=${ISO_DATE.test(date) ? date : ""}&visit=${appointmentId}&updated=${to}`);
}

/**
 * Completes a visit and records what staff entered. Vaccines are recorded
 * only for people who may edit pets (patients.manage); for anyone else they
 * are ignored, never trusted from the form.
 */
export async function completeVisitAction(appointmentId: string, date: string, _: ActionResult | null, f: FormData): Promise<ActionResult> {
  let patientId: string;
  try {
    const { shell, actor } = await allowed("schedule.manage");
    const id = uuid(appointmentId, "visit");
    patientId = await withTransaction(shell.clinic, async (tx) => {
      await completeVisit(tx, {
        locationId: shell.location.id,
        appointmentId: id,
        actor,
        now: new Date(),
        canRecordVaccines: shell.permissions.has("patients.manage"),
        outcome: { weightKg: String(f.get("weightKg") ?? ""), vaccineIds: f.getAll("vaccineIds").map(String) },
      });
      return (await getAppointment(tx, shell.location.id, id)).patient_id;
    });
  } catch (error) {
    return { ...toActionError(error), ...(error instanceof ValidationError ? { values: formValues(f) } : {}) } as ActionResult;
  }
  revalidatePath("/schedule");
  revalidatePath("/overview");
  revalidatePath(`/patients/${patientId}`);
  redirect(`/schedule?date=${ISO_DATE.test(date) ? date : ""}&visit=${appointmentId}&updated=completed`);
}

export async function cancelAction(appointmentId: string, date: string, _: ActionResult | null, f: FormData): Promise<ActionResult> {
  try {
    const { shell, actor } = await allowed("schedule.manage");
    const reason = String(f.get("reason") ?? "").trim();
    if (!reason) throw new ValidationError("Choose a reason.", { field: "reason" });
    await withTransaction(shell.clinic, (tx) =>
      cancelAppointment(tx, { locationId: shell.location.id, appointmentId: uuid(appointmentId, "visit"), reason, actor, lateCancel: f.get("late") === "on" }),
    );
    await offerFreedTime(shell, appointmentId);
  } catch (error) {
    return toActionError(error);
  }
  revalidatePath("/schedule");
  revalidatePath("/overview");
  redirect(`/schedule?date=${ISO_DATE.test(date) ? date : ""}&cancelled=1`);
}
