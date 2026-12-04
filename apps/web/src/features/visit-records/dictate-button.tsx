"use client";

// Speaking a note. One flow (useDictateFlow) shared by three pieces in the
// note composer, so they always show the same recording:
//   DictateStart       the big "Speak your note" card while the note is empty
//   DictateMicButton   the small mic in the toolbar once there is text
//   DictatePanel       recording bar (timer, live level, Stop), sending,
//                      errors, and the dictated text to check
// The recording goes to the server for speech to text. Without the AI scribe
// the words are shown to check before "Add to note"; with it ("auto"), they go
// into the box and a clinical note draft starts, which the doctor checks and
// approves. Nothing is saved until Save.
import { useEffect, useRef, useState } from "react";
import { Loader2, Mic, MicOff, Plus, RotateCcw, Square, Trash2, X } from "lucide-react";
import { DICTATION_LIMITS, DICTATION_SPEECH } from "@vetrix/domain";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { DictationResult } from "./actions";
import { dictationLog } from "./dictation-debug";
import { useDictation, type Recording } from "./use-dictation";

export type DictateFn = (form: FormData) => Promise<DictationResult>;

const clock = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;

export function useDictateFlow({
  dictate,
  onText,
  auto,
}: {
  dictate: DictateFn;
  onText: (text: string) => void;
  /** With the AI scribe: words go straight into the box, then `onAdded` starts the clinical note draft. */
  auto?: { onAdded: () => void };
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
    if (auto) {
      dictationLog("Speak your note (scribe): words added to the note box, clinical note draft requested");
      onText(r.text);
      setAdded(true);
      auto.onAdded();
      return { ok: true };
    }
    dictationLog("AI text (shown to check, not in the note yet):", { text: r.text });
    setDraft(r.text);
    return { ok: true };
  });
  return {
    d,
    draft,
    added,
    lastId,
    auto: Boolean(auto),
    /** Something to show in the panel (recording, sending, an error, text to check). */
    active: d.status !== "idle" || draft !== null || d.error !== null,
    start: () => {
      setAdded(false);
      setDraft(null);
      setLastId(null);
      void d.start();
    },
    addDraft: () => {
      if (draft === null) return;
      dictationLog("Add to note: text appended to the note box (still not saved)");
      onText(draft);
      setDraft(null);
      setAdded(true);
    },
    discardDraft: () => setDraft(null),
  };
}

export type DictateFlow = ReturnType<typeof useDictateFlow>;

/** The big start card while the note is empty: the obvious first action. */
export function DictateStart({ flow, kind }: { flow: DictateFlow; kind: string }) {
  if (flow.d.supported === false) return null;
  const starting = flow.d.status === "starting" || flow.d.supported === null;
  return (
    <div className="grid justify-items-center gap-2 border-b bg-primary/5 px-4 py-5 text-center">
      <button
        type="button"
        onClick={flow.start}
        disabled={starting}
        className="flex size-16 cursor-pointer items-center justify-center rounded-full bg-primary text-primary-foreground shadow-card transition hover:scale-105 hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-60"
        aria-describedby="dictate-start-help"
      >
        {flow.d.status === "starting" ? <Loader2 className="size-7 animate-spin" aria-hidden /> : <Mic className="size-7" aria-hidden />}
        <span className="sr-only">Speak your note</span>
      </button>
      <p className="text-body font-semibold">Speak your note</p>
      <p id="dictate-start-help" className="max-w-md text-small text-muted-foreground">
        Tap the microphone, say what you found and did, then tap Stop.
        {flow.auto ? " Vetrix writes it up as a clinical note for you to check." : " You check the words before they go in."}
        {kind === "note" && <> For what the owner told you, start with &ldquo;Owner says…&rdquo;.</>}
      </p>
      {flow.auto && (
        <ol className="flex flex-wrap justify-center gap-x-3 gap-y-1 text-caption text-muted-foreground" aria-label="Steps">
          <li><span className="font-semibold text-primary">1</span> Speak</li>
          <li aria-hidden>→</li>
          <li><span className="font-semibold text-primary">2</span> Check the draft</li>
          <li aria-hidden>→</li>
          <li><span className="font-semibold text-primary">3</span> Approve and save</li>
        </ol>
      )}
      <p className="text-caption text-muted-foreground">or type it in the box below</p>
    </div>
  );
}

/** The small mic in the toolbar once the note has text. */
export function DictateMicButton({ flow }: { flow: DictateFlow }) {
  if (flow.d.supported === false || flow.active) return null;
  return (
    <Button type="button" variant="outline" size="sm" disabled={flow.d.status === "starting" || flow.d.supported === null} onClick={flow.start}>
      <Mic aria-hidden /> Speak more
    </Button>
  );
}

/**
 * Live level bars from the microphone's loudness, so the doctor can see it is
 * hearing them. Polled each animation frame; quiet bars stay grey.
 */
function LevelBars({ level }: { level: () => number }) {
  const [bars, setBars] = useState<number[]>(() => Array(16).fill(0));
  const frame = useRef(0);
  useEffect(() => {
    let last = 0;
    const tick = (t: number) => {
      if (t - last > 80) {
        last = t;
        // Speech sits around 0.015–0.2 RMS: scale so normal speech fills most of the bar.
        const v = Math.min(1, level() / (DICTATION_SPEECH.minLevel * 8));
        setBars((b) => [...b.slice(1), v]);
      }
      frame.current = requestAnimationFrame(tick);
    };
    frame.current = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame.current);
  }, [level]);
  return (
    <span className="flex h-6 items-center gap-0.5" aria-hidden>
      {bars.map((v, i) => (
        <span
          key={i}
          // Bars at speech level (v ≥ 1/8, i.e. RMS ≥ minLevel) are red; quieter ones grey.
          className={cn("w-1 rounded-full transition-[height] duration-75", v >= 1 / 8 ? "bg-destructive" : "bg-muted-foreground/30")}
          style={{ height: `${Math.max(12, v * 100)}%` }}
        />
      ))}
    </span>
  );
}

/** Recording bar, sending, errors and the dictated text to check. Full width, above the text box. */
export function DictatePanel({ flow }: { flow: DictateFlow }) {
  const { d, draft, added, lastId } = flow;
  const left = DICTATION_LIMITS.maxSeconds - d.seconds;
  // After a few seconds with no speech at all, say so: silent recordings are refused (the AI would invent words).
  const voiced = d.status === "recording" ? d.voicedMs() : null;
  const silent = d.status === "recording" && d.seconds >= 4 && voiced === 0;
  if (!flow.active && !(added && d.status === "idle")) return null;
  return (
    <div className="grid gap-2 border-b p-3" aria-live="polite">
      {d.status === "recording" && (
        <div className="flex flex-wrap items-center gap-3 rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2">
          <span className="flex items-center gap-2 text-small font-semibold text-destructive">
            <span className="size-2.5 animate-pulse rounded-full bg-destructive" aria-hidden /> Listening…
          </span>
          <span className="text-small tabular-nums text-muted-foreground">
            {clock(d.seconds)} / {clock(DICTATION_LIMITS.maxSeconds)}
          </span>
          <LevelBars level={d.level} />
          <span className="ml-auto flex gap-2">
            <Button type="button" variant="ghost" size="sm" onClick={d.cancel}>
              <X aria-hidden /> Cancel
            </Button>
            <Button type="button" variant="destructive" onClick={d.stop}>
              <Square aria-hidden /> Stop
            </Button>
          </span>
          {left <= 30 && <p className="basis-full text-caption text-muted-foreground">Stops by itself in {left} s.</p>}
          {silent && (
            <p className="flex basis-full items-center gap-1.5 text-caption font-medium text-destructive">
              <MicOff className="size-3.5" aria-hidden /> We can&apos;t hear you. Check the microphone is on and not muted, or move closer.
            </p>
          )}
        </div>
      )}
      {d.status === "sending" && (
        <p className="flex items-center gap-2 text-small text-muted-foreground">
          <Loader2 className="size-4 animate-spin" aria-hidden /> {flow.auto ? "Writing your words down…" : "Turning speech into text…"}
        </p>
      )}
      {d.status === "failed" && (
        <div className="flex flex-wrap gap-2">
          <Button type="button" size="sm" onClick={d.retry}>
            <RotateCcw aria-hidden /> Try again
          </Button>
          <Button type="button" variant="ghost" size="sm" onClick={d.discard}>
            <Trash2 aria-hidden /> Discard recording
          </Button>
        </div>
      )}
      {d.error && (
        <p className="text-caption text-destructive">
          {d.error}
          {d.status === "failed" && " Your recording is kept on this page until you send or discard it."}
          {lastId && <span className="block text-muted-foreground">Reference: {lastId.slice(0, 8)}</span>}
        </p>
      )}
      {draft && (
        <div className="grid gap-2 rounded-lg border border-primary/30 bg-card p-3 shadow-card">
          <p className="flex items-center gap-1.5 text-caption font-semibold text-primary">
            <Mic className="size-3.5" aria-hidden /> What you said: check it before adding
          </p>
          <p className="whitespace-pre-line text-small">{draft}</p>
          <p className="text-caption text-muted-foreground">Speech to text can mishear medicines and numbers, and can add words that weren&apos;t said.</p>
          <div className="flex gap-2">
            <Button type="button" size="sm" onClick={flow.addDraft}>
              <Plus aria-hidden /> Add to note
            </Button>
            <Button type="button" variant="ghost" size="sm" onClick={flow.discardDraft}>
              Discard
            </Button>
          </div>
        </div>
      )}
      {added && !draft && d.status === "idle" && !d.error && (
        <p className="text-caption text-muted-foreground">
          {flow.auto ? "Your words are in the note. The clinical note draft is below: check it, then approve." : "Added to the note. Check medicines, doses and numbers before you save."}
        </p>
      )}
    </div>
  );
}
