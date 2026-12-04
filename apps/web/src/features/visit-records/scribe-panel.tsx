"use client";

// AI scribe: "Draft note" beside the note box (Module 4), and the draft it
// returns. Module 5 (approved 2 Dec 2026): a doctor edits each section and
// approves with one click; the approved text replaces the note box and is
// saved with the normal Save button. Others see the draft read-only.
// Module 6: the server's signed receipt for the draft travels with the note.
// History stays read-only and is not copied into the note.
import { useEffect, useRef, useState, useTransition } from "react";
import { CheckCircle2, ExternalLink, FileText, Loader2, X } from "lucide-react";
import {
  composeApprovedNote,
  fitsInNote,
  SCRIBE_DRAFT_LIMITS,
  SCRIBE_PROBLEM_LABEL,
  SCRIBE_SECTION_LABEL,
  scribeSectionTexts,
  VISIT_RECORD_LIMITS,
  type ScribeDraft,
  type ScribeDraftLine,
  type ScribeNoteSection,
} from "@vetrix/domain";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";

export type ScribeDraftFn = (transcript: string) => Promise<{ ok: true; draft: ScribeDraft; source: "ai" | "sandbox"; receipt: string } | { ok: false; error: string }>;

export interface ScribeProps {
  draftNote: ScribeDraftFn;
  testOnly: boolean;
  /** A doctor: records.prescribe and a login linked to a doctor here. Checked again on the server on save. */
  canApprove: boolean;
  /** Shown instead of the Approve button, saying why. */
  blockedReason?: string | null;
  /** For links from a source chip to the visit it came from. */
  patientId: string;
}

export function ScribeDraftButton({
  scribe,
  text,
  onApprove,
  className,
  draftRequest = 0,
}: {
  scribe: ScribeProps;
  /** Changes when "Speak your note" has added words: start a draft from the box. */
  draftRequest?: number;
  /** "contents" in the note toolbar: the button sits in the row, the draft below it. */
  className?: string;
  /** The note box: what the draft is built from. */
  text: string;
  /** receipt: signed by the server for this draft; sent with Save note. */
  onApprove: (note: string, receipt: string) => void;
}) {
  const [result, setResult] = useState<{ draft: ScribeDraft; source: "ai" | "sandbox"; receipt: string } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, start] = useTransition();
  const words = text.trim().length;
  const ask = () =>
    start(async () => {
      setProblem(null);
      const r = await scribe.draftNote(text);
      if (r.ok) setResult({ draft: r.draft, source: r.source, receipt: r.receipt });
      else setProblem(r.error);
    });
  // Always the latest `ask` (it reads the latest text), for the effect below.
  const askRef = useRef(ask);
  askRef.current = ask;
  useEffect(() => {
    if (draftRequest > 0) askRef.current();
  }, [draftRequest]);
  return (
    <div className={cn("grid gap-2", className)}>
      <Button
        type="button"
        variant="secondary"
        size="sm"
        disabled={busy || words < SCRIBE_DRAFT_LIMITS.minDictationChars || words > SCRIBE_DRAFT_LIMITS.maxDictationChars}
        title={
          words < SCRIBE_DRAFT_LIMITS.minDictationChars
            ? "Speak or type what you found first"
            : "Sorts your words into Subjective, Objective, Assessment and Plan (SOAP), with the pet's history as background"
        }
        onClick={ask}
      >
        {busy ? <Loader2 className="animate-spin" aria-hidden /> : <FileText aria-hidden />} {busy ? "Writing the clinical note…" : "Turn into clinical note"}
      </Button>
      {problem && <p className="basis-full text-caption text-destructive">{problem}</p>}
      {result && (
        <ScribeDraftView
          key={JSON.stringify(result.draft)}
          draft={result.draft}
          source={result.source}
          canApprove={scribe.canApprove}
          blockedReason={scribe.blockedReason ?? null}
          patientId={scribe.patientId}
          noteHasText={words > 0}
          onClose={() => setResult(null)}
          onApprove={(note) => {
            onApprove(note, result.receipt);
            setResult(null);
          }}
        />
      )}
    </div>
  );
}

/** Where a line came from. A past record links to its visit (opens in a new tab, so the draft stays). */
function Sources({ line, patientId }: { line: ScribeDraftLine; patientId: string }) {
  return (
    <p className="flex flex-wrap gap-1">
      {line.sources.map((src) =>
        src.source?.visitId ? (
          <a
            key={src.key}
            href={`/patients/${patientId}/visits/${src.source.visitId}`}
            target="_blank"
            rel="noopener"
            className="inline-flex items-center gap-1 rounded-full bg-muted px-2.5 py-0.5 text-caption font-semibold text-primary hover:underline"
            title="Open the visit this came from"
          >
            {src.label}
            <ExternalLink className="size-3" aria-hidden />
          </a>
        ) : (
          <Badge key={src.key} variant="muted" title={src.source ? "A record without its own visit" : "Said today"}>
            {src.label}
          </Badge>
        ),
      )}
    </p>
  );
}

function ScribeDraftView({
  draft,
  source,
  canApprove,
  blockedReason,
  patientId,
  noteHasText,
  onClose,
  onApprove,
}: {
  draft: ScribeDraft;
  source: "ai" | "sandbox";
  canApprove: boolean;
  blockedReason: string | null;
  patientId: string;
  noteHasText: boolean;
  onClose: () => void;
  onApprove: (note: string) => void;
}) {
  const initial = scribeSectionTexts(draft);
  const [texts, setTexts] = useState(initial);
  const [confirming, setConfirming] = useState(false);
  // SOAP sections are always offered to the doctor (an empty one can be filled in);
  // "Doctor's words" only when the Sandbox draft has them.
  const shown: ScribeNoteSection[] = ["subjective", "objective", "assessment", "plan", ...(draft.sections.unsorted.length ? (["unsorted"] as const) : [])];
  const visible = canApprove ? shown : shown.filter((s) => draft.sections[s].length > 0);
  const note = composeApprovedNote(texts);
  // Whether the doctor changed it is worked out by the server on save (fingerprint), not here.
  const approve = () => onApprove(note);

  return (
    <section aria-label="AI note draft" className="grid basis-full gap-3 rounded-lg border border-primary/30 bg-card p-3 shadow-card">
      <div className="flex items-start justify-between gap-2">
        <p className="flex flex-wrap items-center gap-2 text-caption font-semibold text-primary">
          <FileText className="size-3.5" aria-hidden /> Note draft: not saved. Check every line.
          {source === "sandbox" && <Badge variant="muted">Sandbox</Badge>}
        </p>
        <Button type="button" variant="ghost" size="sm" onClick={onClose} aria-label="Close the draft">
          <X aria-hidden />
        </Button>
      </div>
      {source === "sandbox" && (
        <p className="text-caption text-muted-foreground">Without the AI key nothing is sorted: your words and the pet&apos;s records are shown as they are.</p>
      )}
      {draft.removed > 0 && (
        <div className="rounded-md border border-warning/40 bg-warning-soft px-2.5 py-1.5 text-caption text-warning-text">
          <p className="font-semibold">
            {draft.removed} AI {draft.removed === 1 ? "line was" : "lines were"} removed. Check that nothing you said is missing:
          </p>
          <ul className="mt-0.5 list-disc pl-4">
            {Object.entries(draft.removedWhy).map(([why, n]) => (
              <li key={why}>
                {n} {SCRIBE_PROBLEM_LABEL[why as keyof typeof SCRIBE_PROBLEM_LABEL] ?? why}
              </li>
            ))}
          </ul>
        </div>
      )}

      {visible.map((s) => (
        <div key={s} className="grid gap-1.5">
          <h4 className="text-small font-semibold">
            {canApprove ? <label htmlFor={`scribe-${s}`}>{SCRIBE_SECTION_LABEL[s]}</label> : SCRIBE_SECTION_LABEL[s]}
          </h4>
          {canApprove ? (
            <Textarea
              id={`scribe-${s}`}
              value={texts[s]}
              onChange={(e) => setTexts((t) => ({ ...t, [s]: e.target.value }))}
              placeholder={s === "assessment" || s === "plan" ? "Only what you decided. Leave empty if none." : undefined}
              className="min-h-16 bg-background"
            />
          ) : (
            <p className="whitespace-pre-line text-small">{texts[s]}</p>
          )}
          {draft.sections[s].map((line, i) => (
            <div key={i} className="flex flex-wrap items-center gap-1 text-caption text-muted-foreground">
              <span className="sr-only">Line {i + 1} from:</span>
              <Sources line={line} patientId={patientId} />
            </div>
          ))}
        </div>
      ))}

      {draft.sections.history.length > 0 && (
        <div className="grid gap-1.5 border-t pt-3">
          <h4 className="text-small font-semibold">{SCRIBE_SECTION_LABEL.history}</h4>
          <p className="text-caption text-muted-foreground">Past records, for background only: not findings from today, and not copied into the note.</p>
          <ul className="grid gap-1.5">
            {draft.sections.history.map((line, i) => (
              <li key={i} className="grid gap-1">
                <p className="whitespace-pre-line text-small">{line.text}</p>
                <Sources line={line} patientId={patientId} />
              </li>
            ))}
          </ul>
        </div>
      )}
      {draft.historyOmitted > 0 && <p className="text-caption text-muted-foreground">{draft.historyOmitted} older notes were not considered.</p>}

      {canApprove ? (
        <div className="grid gap-2 border-t pt-3">
          {!fitsInNote(note) && (
            <p className="text-caption text-destructive">
              {note ? `The note is over ${VISIT_RECORD_LIMITS.entryChars.toLocaleString("en-US")} characters. Shorten it first.` : "Every section is empty."}
            </p>
          )}
          {confirming ? (
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-small">This replaces the text in the note box.</span>
              <Button type="button" size="sm" onClick={approve}>
                Replace with approved draft
              </Button>
              <Button type="button" variant="ghost" size="sm" onClick={() => setConfirming(false)}>
                Cancel
              </Button>
            </div>
          ) : (
            <div className="flex flex-wrap items-center gap-2">
              <Button type="button" size="sm" disabled={!fitsInNote(note)} onClick={() => (noteHasText ? setConfirming(true) : approve())}>
                <CheckCircle2 aria-hidden /> Approve and add to note
              </Button>
              <span className="text-caption text-muted-foreground">You approve it as your note. It is saved when you press Save note.</span>
            </div>
          )}
        </div>
      ) : (
        <p className="border-t pt-3 text-caption text-muted-foreground">{blockedReason ?? "A doctor must approve this draft before it goes into the note."}</p>
      )}
    </section>
  );
}
