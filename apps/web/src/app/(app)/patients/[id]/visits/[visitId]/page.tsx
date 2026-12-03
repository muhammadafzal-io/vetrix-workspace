// One visit's record: notes, recommendations, prescriptions and photos.
// Needs records.view; adding needs records.write (records.prescribe for
// prescriptions). Removed entries are hidden unless "Show removed" is on;
// they are never deleted.
//
// Layout (redesigned 3 Dec 2026): the patient at a glance on top; the note
// composer first (the doctor's main job), then today's record as a timeline;
// history, prescriptions and photos in the side column, with their "Add"
// forms closed until asked for. Rules are unchanged: every action is checked
// on the server.
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Camera, ClipboardList, Eye, EyeOff, Lock, PenLine, Pill, Sparkles } from "lucide-react";
import { canApproveScribeDraft, PRESCRIPTION_ROUTE_LABEL, scribeApprovalBlocked, trace, VISIT_ENTRY_LABEL, VISIT_RECORD_LIMITS, type PrescriptionRoute } from "@vetrix/domain";
import { getPatient, linkedDoctor, loadVisitRecord, patientHealthSummary, weightHistory, type VisitEntryRow } from "@vetrix/db/runtime";
import { Badge } from "@/components/ui/badge";
import { assertId, orNotFound, requirePage } from "@/features/clients/access";
import { addEntryAction, addPrescriptionAction, draftNoteAction, editEntryAction, readPrescriptionAction, tidyNoteAction, transcribeDictationAction, uploadPhotoAction, voidRecordAction } from "@/features/visit-records/actions";
import { AtAGlance } from "@/features/visit-records/at-a-glance";
import { PhotoGallery } from "@/features/visit-records/photo-gallery";
import { RecordFooter } from "@/features/visit-records/record-actions";
import { EntryForm, PhotoUpload, PrescriptionForm } from "@/features/visit-records/record-forms";
import { RecordPanel } from "@/features/visit-records/record-panel";
import { VisitHeader } from "@/features/visit-records/visit-header";
import { dictationMode, getEnv, scribeMode } from "@/lib/env";
import { aiMode, transcriptionAvailable } from "@/lib/ai";
import { clinicToday, formatDate } from "@/lib/clinic-date";
import { cn } from "@/lib/utils";

export const metadata: Metadata = { title: "Visit record · Vetrix" };
// Server actions on this page (AI note draft up to 45 s, speech to text, photo
// upload) run under this page's time limit on Vercel.
export const maxDuration = 60;

function Removed({ row }: { row: { voidedAt: Date | null; voidReason: string | null } }) {
  if (!row.voidedAt) return null;
  return <Badge variant="muted">Removed: {row.voidReason}</Badge>;
}

export default async function VisitRecordPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string; visitId: string }>;
  searchParams: Promise<{ removed?: string }>;
}) {
  const shell = await requirePage("records.view");
  const { id, visitId } = await params;
  const patientId = assertId(id);
  const appointmentId = assertId(visitId);
  const showRemoved = (await searchParams).removed === "1";
  const tz = shell.location.timezone;
  const today = clinicToday(tz);
  // The record and the patient's background, read in parallel. Every read is
  // limited to this location; the visit must belong to this pet (below).
  const [record, patient, summary, weights, myDoctor] = await Promise.all([
    orNotFound(loadVisitRecord(shell.clinic, shell.location.id, appointmentId, { includeVoided: showRemoved })),
    orNotFound(getPatient(shell.clinic, shell.location.id, patientId)),
    orNotFound(patientHealthSummary(shell.clinic, shell.location.id, patientId, today)),
    weightHistory(shell.clinic, shell.location.id, patientId).catch(() => []),
    // Is the signed-in person a doctor here? (login linked on the Team page; phase 2)
    linkedDoctor(shell.clinic, shell.location.id, shell.access.staffUserId),
  ]);
  if (record.visit.patientId !== patientId) notFound();

  const { visit } = record;
  const me = shell.access.staffUserId;
  const now = Date.now();
  const recordable = ["checked_in", "in_progress", "completed"].includes(visit.status);
  const canWrite = recordable && shell.permissions.has("records.write");
  const canPrescribe = recordable && shell.permissions.has("records.prescribe");
  const canEdit = (e: VisitEntryRow) =>
    canWrite && !e.voidedAt && e.authorId === me && now - e.createdAt.getTime() <= VISIT_RECORD_LIMITS.editWindowHours * 3_600_000;
  const at = (d: Date) => new Intl.DateTimeFormat("en-US", { timeZone: tz, day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }).format(d);
  const self = `/patients/${patientId}/visits/${appointmentId}`;
  // "Tidy with AI" needs the OpenAI key; quick prescription entry also works with Sandbox rules.
  const tidy = aiMode() === "openai" ? tidyNoteAction.bind(null, appointmentId) : undefined;
  // Dictation: off, or on with a "test data only" banner until the OpenAI
  // data-processing terms are confirmed (decided 1 Dec 2026).
  const dictating = dictationMode(getEnv());
  // Shown only with an OpenAI key: there is no sandbox speech to text (no made-up words in clinical notes).
  const dictation = dictating !== "off" && transcriptionAvailable() ? { dictate: transcribeDictationAction.bind(null, appointmentId), testOnly: dictating === "test" } : undefined;
  trace("page", "visits/[visitId]/page.tsx › VisitRecordPage", `dictation: VISIT_DICTATION=${dictating}, OpenAI key ${transcriptionAvailable() ? "set" : "missing"}, may write ${canWrite} → Dictate button ${dictation && canWrite ? "shown" : "hidden"}`);
  // AI scribe (Module 4): a SOAP draft from the doctor's words. Off, or on with a
  // "test data only" banner until the OpenAI data terms are confirmed.
  const scribing = scribeMode(getEnv());
  const scribe =
    scribing !== "off"
      ? {
          draftNote: draftNoteAction.bind(null, appointmentId),
          testOnly: scribing === "test",
          canApprove: canApproveScribeDraft(shell.permissions, myDoctor !== null),
          blockedReason: scribeApprovalBlocked(shell.permissions, myDoctor !== null),
          patientId,
        }
      : undefined;
  // The signed-in doctor prescribes by default; else the visit's doctor.
  const defaultDoctor = myDoctor?.id ?? (record.doctors.some((d) => d.id === visit.providerId) ? visit.providerId : null);
  const live = (rows: { voidedAt: Date | null }[]) => rows.filter((r) => !r.voidedAt).length;

  return (
    <>
      <nav aria-label="Breadcrumb" className="mb-3 text-small text-muted-foreground">
        <Link href="/patients" className="hover:text-foreground hover:underline">
          Patients
        </Link>{" "}
        /{" "}
        <Link href={`/patients/${patientId}?tab=history`} className="hover:text-foreground hover:underline">
          {visit.patientName}
        </Link>{" "}
        / <span className="text-foreground">Visit record</span>
      </nav>

      <VisitHeader visit={visit} patient={patient} summary={summary} weights={weights} today={today} patientHref={`/patients/${patientId}`} />

      <div className="mb-5 flex flex-wrap items-center justify-between gap-2 text-caption text-muted-foreground">
        <p className="flex items-center gap-1.5">
          <Lock className="size-3.5 shrink-0" aria-hidden /> Staff only: never shared with the owner or the front-desk AI. Records are removed with a reason, never deleted.
        </p>
        <Link href={showRemoved ? self : `${self}?removed=1`} scroll={false} className="flex items-center gap-1 font-medium text-primary hover:underline">
          {showRemoved ? <EyeOff className="size-3.5" aria-hidden /> : <Eye className="size-3.5" aria-hidden />}
          {showRemoved ? "Hide removed" : "Show removed"}
        </Link>
      </div>
      {!recordable && (
        <p className="mb-5 rounded-lg border border-warning/40 bg-warning-soft p-4 text-small text-warning-text">
          {visit.status === "cancelled" || visit.status === "no_show"
            ? "This visit did not happen, so nothing can be added."
            : "Notes, prescriptions and photos can be added once the pet is checked in."}
        </p>
      )}

      <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
        <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] content-start gap-5">
          {canWrite && (
            <section className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-4 rounded-xl border bg-card p-5 shadow-card" aria-labelledby="compose-title">
              <h2 id="compose-title" className="flex items-center gap-2 text-body font-semibold">
                <PenLine className="size-4 text-primary" aria-hidden /> Write today&apos;s note
              </h2>
              <EntryForm action={addEntryAction.bind(null, patientId, appointmentId)} today={today} tidy={tidy} dictation={dictation} scribe={scribe} />
            </section>
          )}

          <section className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-4 rounded-xl border bg-card p-5 shadow-card" aria-labelledby="record-title">
            <h2 id="record-title" className="flex items-center gap-2 text-body font-semibold">
              <ClipboardList className="size-4 text-primary" aria-hidden /> Notes and recommendations
              <span className="rounded-full bg-muted px-2 py-0.5 text-caption font-medium text-muted-foreground">{live(record.entries)}</span>
            </h2>
            {record.entries.length === 0 ? (
              <p className="rounded-lg border border-dashed p-6 text-center text-small text-muted-foreground">Nothing written for this visit yet.</p>
            ) : (
              <ol className="relative grid gap-3 border-l-2 border-muted pl-4">
                {record.entries.map((e) => (
                  <li key={e.id} className={cn("relative grid gap-2 rounded-lg border bg-card p-3 transition-colors hover:border-primary/30", e.voidedAt && "opacity-60")}>
                    <span
                      className={cn("absolute -left-[23px] top-4 size-3 rounded-full border-2 border-card", e.kind === "recommendation" ? "bg-accent" : "bg-primary")}
                      aria-hidden
                    />
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Badge variant={e.kind === "recommendation" ? "secondary" : "muted"}>{VISIT_ENTRY_LABEL[e.kind]}</Badge>
                      {e.followUpOn && <Badge variant="warning">Follow up {formatDate(e.followUpOn)}</Badge>}
                      {e.aiOrigin === "scribe" && (
                        <Badge variant="outline" className="border-primary/40 text-primary">
                          <Sparkles className="size-3" aria-hidden /> AI scribe{e.aiEdited ? " · edited" : ""}
                        </Badge>
                      )}
                      <Removed row={e} />
                    </div>
                    <p className={cn("whitespace-pre-line text-body leading-relaxed", e.voidedAt && "line-through")}>{e.body}</p>
                    {e.aiOrigin === "scribe" && (
                      <details className="rounded-md bg-muted/40 px-2.5 py-1.5 text-caption text-muted-foreground">
                        <summary className="cursor-pointer">
                          Drafted by the AI scribe, approved by {e.authorName ?? "staff"}. Cited {e.aiSources?.length ?? 0}{" "}
                          {e.aiSources?.length === 1 ? "record" : "records"}
                          {e.aiLinesRemoved ? `; ${e.aiLinesRemoved} AI ${e.aiLinesRemoved === 1 ? "line" : "lines"} removed by the check` : ""}
                        </summary>
                        <ul className="mt-1 grid gap-0.5 pl-4">
                          {(e.aiSources ?? []).map((src) => (
                            <li key={`${src.table}:${src.id}`} className="list-disc">
                              {src.visitId && src.visitId !== appointmentId ? (
                                <Link href={`/patients/${patientId}/visits/${src.visitId}`} className="text-primary hover:underline">
                                  {src.label}
                                </Link>
                              ) : (
                                src.label
                              )}
                            </li>
                          ))}
                          <li className="list-disc">The doctor&apos;s own words that day</li>
                        </ul>
                      </details>
                    )}
                    <RecordFooter
                      meta={
                        <>
                          {e.authorName ?? "Staff"} · {at(e.createdAt)}
                          {e.updatedAt.getTime() - e.createdAt.getTime() > 1000 && ` · edited ${at(e.updatedAt)}`}
                        </>
                      }
                      edit={
                        canEdit(e)
                          ? { action: editEntryAction.bind(null, patientId, appointmentId, e.id), body: e.body, followUpOn: e.followUpOn, isRecommendation: e.kind === "recommendation", tidy }
                          : undefined
                      }
                      remove={!e.voidedAt && canWrite ? { action: voidRecordAction.bind(null, patientId, appointmentId, "entry", e.id), what: VISIT_ENTRY_LABEL[e.kind].toLowerCase() } : undefined}
                    />
                  </li>
                ))}
              </ol>
            )}
          </section>
        </div>

        <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] content-start gap-5">
          <RecordPanel
            title="Prescriptions"
            count={live(record.prescriptions)}
            icon={<Pill aria-hidden />}
            addLabel={canPrescribe ? "Add" : undefined}
            form={
              canPrescribe ? (
                <PrescriptionForm action={addPrescriptionAction.bind(null, patientId, appointmentId)} doctors={record.doctors} defaultDoctor={defaultDoctor} readRx={readPrescriptionAction} />
              ) : undefined
            }
          >
            {record.prescriptions.length === 0 ? (
              <p className="text-small text-muted-foreground">No prescriptions for this visit.</p>
            ) : (
              <ul className="grid gap-2">
                {record.prescriptions.map((p) => (
                  <li key={p.id} className={cn("grid gap-1 rounded-lg border p-3", p.voidedAt && "opacity-60")}>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className={cn("font-semibold", p.voidedAt && "line-through")}>
                        {p.drugName}
                        {p.strength && <span className="font-normal text-muted-foreground"> {p.strength}</span>}
                      </span>
                      {p.controlled && <Badge variant="danger">Controlled</Badge>}
                      <Removed row={p} />
                    </div>
                    <p className="text-small">
                      {[p.dose, p.route ? PRESCRIPTION_ROUTE_LABEL[p.route as PrescriptionRoute] : null, p.frequency, p.durationDays ? `for ${p.durationDays} day${p.durationDays === 1 ? "" : "s"}` : null]
                        .filter(Boolean)
                        .join(" · ")}
                    </p>
                    <p className="text-caption text-muted-foreground">
                      {[p.quantity ? `Quantity ${p.quantity}` : null, `${p.refills} refill${p.refills === 1 ? "" : "s"}`].filter(Boolean).join(" · ")}
                    </p>
                    {p.instructions && <p className="whitespace-pre-line rounded-md bg-muted/40 px-2.5 py-1.5 text-small">{p.instructions}</p>}
                    <RecordFooter
                      meta={`${p.prescriberName} · recorded by ${p.recordedByName ?? "staff"} · ${at(p.createdAt)}`}
                      remove={!p.voidedAt && canPrescribe ? { action: voidRecordAction.bind(null, patientId, appointmentId, "prescription", p.id), what: "prescription" } : undefined}
                    />
                  </li>
                ))}
              </ul>
            )}
          </RecordPanel>

          <RecordPanel
            title="Photos"
            count={live(record.photos)}
            icon={<Camera aria-hidden />}
            addLabel={canWrite ? "Add" : undefined}
            form={canWrite ? <PhotoUpload action={uploadPhotoAction.bind(null, patientId, appointmentId)} /> : undefined}
          >
            <PhotoGallery
              photos={record.photos.map((ph) => ({
                id: ph.id,
                alt: [ph.bodyArea, ph.caption].filter(Boolean).join(": ") || `Photo of ${visit.patientName}`,
                bodyArea: ph.bodyArea,
                caption: ph.caption,
                meta: `${ph.uploadedByName ?? "Staff"} · ${at(ph.createdAt)}`,
                width: ph.width,
                height: ph.height,
                removed: ph.voidedAt ? (ph.voidReason ?? "removed") : null,
                remove: !ph.voidedAt && canWrite ? voidRecordAction.bind(null, patientId, appointmentId, "photo", ph.id) : undefined,
              }))}
            />
          </RecordPanel>

          <AtAGlance summary={summary} weights={weights} historyHref={`/patients/${patientId}?tab=history`} />
        </div>
      </div>
    </>
  );
}
