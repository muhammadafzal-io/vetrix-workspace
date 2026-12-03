"use client";

// The Dictate control under the note box: records, sends the recording to the
// server for speech to text, and shows the words as a draft. They go into the
// note box only when the doctor chooses "Add to note", and nothing is saved
// until they press Save.
import { useState } from "react";
import { Loader2, Mic, Plus, RotateCcw, Square, Trash2, X } from "lucide-react";
import { DICTATION_LIMITS } from "@vetrix/domain";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { DictationResult } from "./actions";
import { dictationLog } from "./dictation-debug";
import { useDictation, type Recording } from "./use-dictation";

export type DictateFn = (form: FormData) => Promise<DictationResult>;

const clock = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;

export function DictateButton({
  dictate,
  testOnly,
  onText,
  className,
  banner = true,
  auto,
}: {
  dictate: DictateFn;
  testOnly: boolean;
  onText: (text: string) => void;
  /** "contents" in the note toolbar: the controls sit in the row, the dictated text below it. */
  className?: string;
  /** False when the page shows one testing banner for all AI tools. */
  banner?: boolean;
  /**
   * "Dictate SOAP" (scribe phase 2): the words go straight into the note box
   * (no review step) and then `onAdded` starts the SOAP draft, where the
   * doctor checks every line before approving.
   */
  auto?: { label: string; onAdded: () => void };
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const [added, setAdded] = useState(false);
  const [lastId, setLastId] = useState<string | null>(null);
  const d = useDictation(async (recording: Recording) => {
    const f = new FormData();
    const ext = recording.blob.type.includes("mp4") ? "m4a" : recording.blob.type.includes("ogg") ? "ogg" : "webm";
    f.set("audio", new File([recording.blob], `dictation.${ext}`, { type: recording.blob.type }));
    f.set("durationMs", String(recording.durationMs));
    dictationLog("form built: audio file + durationMs → calling transcribeDictationAction (server)", { file: `dictation.${ext}`, bytes: recording.blob.size });
    const sent = performance.now();
    const r = await dictate(f);
    dictationLog(`server answered in ${Math.round(performance.now() - sent)} ms`, r.ok ? { dictationId: r.dictationId, ok: true, chars: r.text.length, seconds: r.seconds } : { ...r });
    setLastId(r.dictationId);
    if (!r.ok) return r;
    dictationLog("AI text (shown as a draft, not in the note yet):", { text: r.text });
    if (auto) {
      dictationLog("Dictate SOAP: words added to the note box, SOAP draft requested");
      onText(r.text);
      setAdded(true);
      auto.onAdded();
      return { ok: true };
    }
    setDraft(r.text);
    return { ok: true };
  });

  if (d.supported === false) {
    dictationLog("DictateButton: this browser can't record → button not shown");
    return null;
  }
  const left = DICTATION_LIMITS.maxSeconds - d.seconds;

  return (
    <div className={cn("grid gap-1.5", className)}>
      {banner && testOnly && (
        <p className="rounded-md border border-warning/40 bg-warning-soft px-2.5 py-1.5 text-caption text-warning-text">
          Dictation is in testing: use test pets and made-up details only.
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2" aria-live="polite">
        {(d.status === "idle" || d.status === "starting") && !draft && (
          <Button type="button" variant="outline" size="sm" disabled={d.status === "starting" || d.supported === null} onClick={() => { setAdded(false); setDraft(null); setLastId(null); void d.start(); }}>
            {d.status === "starting" ? <Loader2 className="animate-spin" aria-hidden /> : <Mic aria-hidden />} {auto?.label ?? "Dictate"}
          </Button>
        )}
        {d.status === "recording" && (
          <>
            <span className="flex items-center gap-1.5 text-small font-semibold text-destructive">
              <span className="size-2 animate-pulse rounded-full bg-destructive" aria-hidden /> Recording {clock(d.seconds)}
            </span>
            {left <= 30 && <span className="text-caption text-muted-foreground">Stops in {left} s</span>}
            <Button type="button" size="sm" onClick={d.stop}>
              <Square aria-hidden /> Stop
            </Button>
            <Button type="button" variant="ghost" size="sm" onClick={d.cancel}>
              <X aria-hidden /> Cancel
            </Button>
          </>
        )}
        {d.status === "sending" && (
          <span className="flex items-center gap-1.5 text-small text-muted-foreground">
            <Loader2 className="size-4 animate-spin" aria-hidden /> Turning speech into text…
          </span>
        )}
        {d.status === "failed" && (
          <>
            <Button type="button" size="sm" onClick={d.retry}>
              <RotateCcw aria-hidden /> Try again
            </Button>
            <Button type="button" variant="ghost" size="sm" onClick={d.discard}>
              <Trash2 aria-hidden /> Discard recording
            </Button>
          </>
        )}
      </div>
      {d.error && (
        <p className="basis-full text-caption text-destructive">
          {d.error}
          {d.status === "failed" && " Your recording is kept on this page until you send or discard it."}
          {lastId && <span className="block text-muted-foreground">Reference: {lastId.slice(0, 8)}</span>}
        </p>
      )}
      {draft && (
        <div className="grid basis-full gap-2 rounded-lg border border-primary/30 bg-card p-3 shadow-card">
          <p className="flex items-center gap-1.5 text-caption font-semibold text-primary">
            <Mic className="size-3.5" aria-hidden /> Dictated text: check it before adding
          </p>
          <p className="whitespace-pre-line text-small">{draft}</p>
          <p className="text-caption text-muted-foreground">Speech to text can mishear medicines and numbers, and can add words that weren&apos;t said.</p>
          <div className="flex gap-2">
            <Button
              type="button"
              size="sm"
              onClick={() => {
                dictationLog("Add to note: draft appended to the note box (still not saved; Save note saves it with dictated=1)");
                onText(draft);
                setDraft(null);
                setAdded(true);
              }}
            >
              <Plus aria-hidden /> Add to note
            </Button>
            <Button type="button" variant="ghost" size="sm" onClick={() => { dictationLog("Discard: draft thrown away"); setDraft(null); }}>
              Discard
            </Button>
          </div>
        </div>
      )}
      {added && !draft && d.status === "idle" && !d.error && (
        <p className="basis-full text-caption text-muted-foreground">Added to the note. Check medicines, doses and numbers before you save.</p>
      )}
    </div>
  );
}
