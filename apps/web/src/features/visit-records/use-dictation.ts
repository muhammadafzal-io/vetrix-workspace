"use client";

// Records the doctor's voice in the browser for dictation.
//
// Audio lifecycle on this side: the recording is held in memory only (never
// localStorage, IndexedDB or disk). It is kept after a failed send so "Try
// again" re-sends the same recording, and dropped when it has been used, on
// Discard or Cancel, or when the page closes. The microphone is released as
// soon as recording stops.
//
// Speech check: while recording, the loudness is measured. A recording with
// no speech in it is not sent, because speech-to-text models invent text
// from silence (see DICTATION_SPEECH in @vetrix/domain).
import { useCallback, useEffect, useRef, useState } from "react";
import { DICTATION_LIMITS, DICTATION_SPEECH, heardSpeech } from "@vetrix/domain";
import { dictationLog } from "./dictation-debug";

const METER_EVERY_MS = 100;

/** Measures how long the microphone hears speech-level sound. null: this browser can't measure. */
function startMeter(stream: MediaStream): { voicedMs: () => number | null; level: () => number; stop: () => void } {
  try {
    const ctx = new AudioContext();
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 2048;
    ctx.createMediaStreamSource(stream).connect(analyser);
    const samples = new Float32Array(analyser.fftSize);
    let voiced = 0;
    let ticks = 0;
    let peak = 0;
    let last = 0;
    dictationLog("loudness meter started", { sampleRate: ctx.sampleRate, everyMs: METER_EVERY_MS, speechLevel: DICTATION_SPEECH.minLevel });
    const timer = setInterval(() => {
      analyser.getFloatTimeDomainData(samples);
      let sum = 0;
      for (const v of samples) sum += v * v;
      const rms = Math.sqrt(sum / samples.length);
      last = rms;
      peak = Math.max(peak, rms);
      if (rms >= DICTATION_SPEECH.minLevel) voiced += METER_EVERY_MS;
      // Once a second: the loudest moment and how much speech so far.
      if (++ticks % (1000 / METER_EVERY_MS) === 0) {
        dictationLog(`loudness: peak RMS ${peak.toFixed(4)} ${peak >= DICTATION_SPEECH.minLevel ? "(speech)" : "(quiet)"}, speech so far ${voiced} ms`);
        peak = 0;
      }
    }, METER_EVERY_MS);
    return {
      voicedMs: () => voiced,
      level: () => last,
      stop: () => {
        clearInterval(timer);
        void ctx.close().catch(() => undefined);
      },
    };
  } catch {
    return { voicedMs: () => null, level: () => 0, stop: () => undefined };
  }
}

/** Formats the server accepts, best first. Chrome/Edge: WebM; Safari: MP4. */
const PREFERRED_TYPES = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg;codecs=opus"];

export type DictationStatus = "idle" | "starting" | "recording" | "sending" | "failed";

export interface Recording {
  blob: Blob;
  durationMs: number;
}

/** The first recording type this browser supports, or null if it can't record. */
function pickType(): string | null {
  if (typeof window === "undefined" || typeof MediaRecorder === "undefined" || !navigator.mediaDevices?.getUserMedia) return null;
  const type = PREFERRED_TYPES.find((t) => MediaRecorder.isTypeSupported(t)) ?? null;
  dictationLog(`pickType(): tried ${PREFERRED_TYPES.join(", ")} → ${type ?? "none supported (button hidden)"}`);
  return type;
}

export function useDictation(send: (recording: Recording) => Promise<{ ok: true } | { ok: false; error: string; retry: boolean }>) {
  const [supported, setSupported] = useState<boolean | null>(null);
  const [status, setStatus] = useState<DictationStatus>("idle");
  const [seconds, setSeconds] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const recorder = useRef<MediaRecorder | null>(null);
  const stream = useRef<MediaStream | null>(null);
  const startedAt = useRef(0);
  const cancelled = useRef(false);
  const kept = useRef<Recording | null>(null);
  const meter = useRef<ReturnType<typeof startMeter> | null>(null);

  // Checked after the first render: the server cannot know the browser.
  useEffect(() => {
    dictationLog("useDictation mounted: can this browser record?");
    setSupported(pickType() !== null);
  }, []);

  const releaseMic = useCallback(() => {
    dictationLog("releaseMic(): stop the loudness meter and the microphone tracks (the browser's mic light goes off)");
    meter.current?.stop();
    meter.current = null;
    stream.current?.getTracks().forEach((t) => t.stop());
    stream.current = null;
  }, []);

  const deliver = useCallback(
    async (recording: Recording) => {
      setStatus("sending");
      setError(null);
      dictationLog("sending the recording to the server action", { bytes: recording.blob.size, type: recording.blob.type, durationMs: recording.durationMs });
      const r = await send(recording).catch(() => ({ ok: false as const, error: "The recording couldn't be sent. Check your connection.", retry: true }));
      dictationLog(r.ok ? "done: recording used and dropped from memory" : r.retry ? `failed (can retry): ${r.error} → recording kept for Try again` : `failed (final): ${r.error} → recording dropped`);
      if (r.ok) {
        kept.current = null; // used: drop it
        setStatus("idle");
      } else if (r.retry) {
        kept.current = recording; // kept for "Try again"
        setError(r.error);
        setStatus("failed");
      } else {
        kept.current = null; // sending it again cannot help: drop it
        setError(r.error);
        setStatus("idle");
      }
    },
    [send],
  );

  const stop = useCallback(() => {
    dictationLog("stop(): ask MediaRecorder to finish → it sends the last piece, then fires onstop");
    if (recorder.current?.state === "recording") recorder.current.stop();
  }, []);

  const start = useCallback(async () => {
    const type = pickType();
    if (!type) return;
    setError(null);
    setSeconds(0);
    kept.current = null;
    cancelled.current = false;
    setStatus("starting");
    dictationLog("Dictate pressed: asking the browser for the microphone", { recorderType: type }, true);
    try {
      stream.current = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
      const track = stream.current.getAudioTracks()[0];
      dictationLog("microphone allowed", { device: track?.label, settings: track?.getSettings() });
    } catch (e) {
      dictationLog(`microphone refused: ${(e as Error).name}`);
      // The page itself may not be allowed the microphone (its policy is set
      // when the document loads); a reload picks up the current policy.
      const blockedByPage = (document as Document & { featurePolicy?: { allowsFeature(f: string): boolean } }).featurePolicy?.allowsFeature("microphone") === false;
      setError(
        blockedByPage
          ? "This page can't use the microphone yet. Reload the page, then tap the microphone again."
          : (e as Error).name === "NotAllowedError"
            ? "Allow the microphone in your browser to dictate (the icon at the left of the address bar)."
            : "No microphone was found.",
      );
      setStatus("idle");
      return;
    }
    const chunks: Blob[] = [];
    let rec: MediaRecorder;
    try {
      rec = new MediaRecorder(stream.current, { mimeType: type, audioBitsPerSecond: DICTATION_LIMITS.audioBitsPerSecond });
    } catch {
      releaseMic();
      setError("Recording couldn't start. Try again, or type the note.");
      setStatus("idle");
      return;
    }
    rec.ondataavailable = (e) => {
      if (e.data.size > 0) chunks.push(e.data);
      dictationLog(`audio piece ${chunks.length}: ${e.data.size} bytes (total ${chunks.reduce((n, c) => n + c.size, 0)})`);
    };
    rec.onstop = () => {
      const voicedMs = meter.current?.voicedMs() ?? null;
      releaseMic();
      recorder.current = null;
      dictationLog("recording stopped, microphone released", { durationMs: Date.now() - startedAt.current, pieces: chunks.length, voicedMs });
      if (cancelled.current) {
        dictationLog("cancelled: recording dropped, nothing sent");
        setStatus("idle");
        return;
      }
      dictationLog(`speech check: ${voicedMs ?? "not measured"} ms of speech (need ${DICTATION_SPEECH.minVoicedMs}) → ${voicedMs === null || heardSpeech(voicedMs) ? "send" : "do not send (silence would make the model invent words)"}`);
      if (voicedMs !== null && !heardSpeech(voicedMs)) {
        // Nothing to transcribe: never send silence (the model would invent words).
        setError("No speech was heard. Check the microphone, then dictate again.");
        setStatus("idle");
        return;
      }
      const recording = { blob: new Blob(chunks, { type: rec.mimeType || type }), durationMs: Date.now() - startedAt.current };
      void deliver(recording);
    };
    try {
      meter.current = startMeter(stream.current);
      startedAt.current = Date.now();
      rec.start(1000); // a piece every second, so nothing is lost if it stops abruptly
      dictationLog("recording", { mimeType: rec.mimeType, pieceEveryMs: 1000, maxSeconds: DICTATION_LIMITS.maxSeconds });
    } catch {
      releaseMic();
      setError("Recording couldn't start. Try again, or type the note.");
      setStatus("idle");
      return;
    }
    recorder.current = rec;
    setStatus("recording");
  }, [deliver, releaseMic]);

  const cancel = useCallback(() => {
    dictationLog("cancel(): mark as cancelled, then stop (onstop will drop the audio)");
    cancelled.current = true;
    stop();
  }, [stop]);

  const retry = useCallback(() => {
    dictationLog("Try again: sending the kept recording again");
    if (kept.current) void deliver(kept.current);
  }, [deliver]);

  const discard = useCallback(() => {
    dictationLog("Discard: kept recording dropped");
    kept.current = null;
    setError(null);
    setStatus("idle");
  }, []);

  // The timer, and the automatic stop at the length limit.
  useEffect(() => {
    if (status !== "recording") return;
    const timer = setInterval(() => {
      const s = Math.floor((Date.now() - startedAt.current) / 1000);
      setSeconds(s);
      if (s >= DICTATION_LIMITS.maxSeconds) {
        dictationLog(`timer: reached ${DICTATION_LIMITS.maxSeconds} s → automatic stop`);
        stop();
      }
    }, 250);
    return () => clearInterval(timer);
  }, [status, stop]);

  // Warn before leaving the page while a recording would be lost.
  useEffect(() => {
    if (status !== "recording" && status !== "sending" && status !== "failed") return;
    dictationLog(`leave-page warning on (status ${status}): closing the tab now would lose the recording`);
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [status]);

  // Leaving the page: stop recording and release the microphone.
  useEffect(
    () => () => {
      cancelled.current = true;
      if (recorder.current?.state === "recording") recorder.current.stop();
      releaseMic();
    },
    [releaseMic],
  );

  /** Live loudness (RMS) for the level bars; 0 when not recording. */
  const level = useCallback(() => meter.current?.level() ?? 0, []);
  /** Speech heard so far in this recording (ms); null when the browser can't measure. */
  const voicedMs = useCallback(() => meter.current?.voicedMs() ?? null, []);
  return { supported, status, seconds, error, start, stop, cancel, retry, discard, level, voicedMs };
}
