// Dictation on visit records (Module 1: recording and upload; approved
// 1 Dec 2026). A doctor records what they say on the visit page; the server
// checks the recording before anything else happens to it.
//
// Rules here are pure (no browser, database or network), so they are tested
// directly. The audio is never kept: it lives in the browser until it is used
// or discarded, and in server memory for one request only.
import { ValidationError } from "./errors";
import { trace } from "./trace";

export const DICTATION_LIMITS = {
  /** Longest recording; the browser stops by itself at this point. */
  maxSeconds: 5 * 60,
  /**
   * Largest upload. Vercel refuses request bodies over 4.5 MB; at the
   * recorder's 64 kbps, 5 minutes is about 2.4 MB.
   */
  maxBytes: 4 * 1024 * 1024,
  /** Recorder bitrate: clear speech for transcription, small uploads. */
  audioBitsPerSecond: 64_000,
  /** Smaller than this is a click, not speech. */
  minBytes: 1024,
  /** At most this many dictations per person in the window below (cost control). */
  perPersonLimit: 20,
  perPersonWindowMs: 10 * 60_000,
} as const;

export type DictationFormat = "webm" | "mp4" | "ogg" | "wav";

/** Browser recording types we accept, without codec details ("audio/webm;codecs=opus" → webm). */
const TYPE_FORMAT: Record<string, DictationFormat> = {
  "audio/webm": "webm",
  "video/webm": "webm", // some browsers label audio-only WebM as video
  "audio/mp4": "mp4",
  "audio/x-m4a": "mp4",
  "audio/m4a": "mp4",
  "audio/aac": "mp4",
  "audio/ogg": "ogg",
  "audio/wav": "wav",
  "audio/wave": "wav",
  "audio/x-wav": "wav",
};

/** The format a browser's claimed type names, or null if it is not one we accept. */
export function normalizeAudioType(contentType: string): DictationFormat | null {
  trace("domain", "visit-dictation.ts › normalizeAudioType", `→ browser label "${contentType}": drop codec details, look up the format`);
  const base = contentType.split(";")[0]!.trim().toLowerCase();
  return TYPE_FORMAT[base] ?? null;
}

const startsWith = (bytes: Uint8Array, at: number, sig: readonly number[]) =>
  bytes.length >= at + sig.length && sig.every((b, i) => bytes[at + i] === b);
const ascii = (s: string) => [...s].map((c) => c.charCodeAt(0));


/**
 * What the file really is, read from its first bytes ("magic numbers"). The
 * type a browser sends is only a label anyone can change; these bytes are
 * the file itself.
 *   WebM: 1A 45 DF A3 (EBML header)
 *   MP4:  "ftyp" at byte 4
 *   Ogg:  "OggS"
 *   WAV:  "RIFF" .... "WAVE"
 */
export function sniffAudioFormat(bytes: Uint8Array): DictationFormat | null {
  trace("domain", "visit-dictation.ts › sniffAudioFormat", `→ first bytes ${[...bytes.slice(0, 12)].map((b) => b.toString(16).padStart(2, "0")).join(" ")}: WebM 1a45dfa3? MP4 "ftyp" at 4? "OggS"? "RIFF…WAVE"?`);
  if (startsWith(bytes, 0, [0x1a, 0x45, 0xdf, 0xa3])) return "webm";
  if (startsWith(bytes, 4, ascii("ftyp"))) return "mp4";
  if (startsWith(bytes, 0, ascii("OggS"))) return "ogg";
  if (startsWith(bytes, 0, ascii("RIFF")) && startsWith(bytes, 8, ascii("WAVE"))) return "wav";
  return null;
}

export interface DictationAudioInput {
  /** The type the browser claimed. */
  contentType: string;
  /** Size in bytes, checked before the contents are read. */
  size: number;
  /** Length the browser measured while recording. */
  durationMs: number;
}

/**
 * Checks what can be checked before reading the file: claimed type, size and
 * length. Throws a ValidationError with a message staff can read.
 */
export function checkDictationUpload(input: DictationAudioInput): DictationFormat {
  trace("domain", "visit-dictation.ts › checkDictationUpload", `→ type "${input.contentType}", ${input.size} bytes (${DICTATION_LIMITS.minBytes}–${DICTATION_LIMITS.maxBytes}), ${input.durationMs} ms (max ${DICTATION_LIMITS.maxSeconds} s)`);
  const claimed = normalizeAudioType(input.contentType);
  if (!claimed) throw new ValidationError("This recording type isn't supported. Try Chrome, Edge or Safari.", { field: "audio" });
  if (!Number.isFinite(input.size) || input.size < DICTATION_LIMITS.minBytes) {
    throw new ValidationError("The recording is empty. Check your microphone and try again.", { field: "audio" });
  }
  if (input.size > DICTATION_LIMITS.maxBytes) throw new ValidationError("The recording is too large (4 MB at most).", { field: "audio" });
  // A little leeway: the browser stops at the limit, timers are not exact.
  if (!Number.isFinite(input.durationMs) || input.durationMs <= 0 || input.durationMs > (DICTATION_LIMITS.maxSeconds + 5) * 1000) {
    throw new ValidationError("Recordings can be up to 5 minutes long.", { field: "audio" });
  }
  return claimed;
}

/**
 * Checks the file's own bytes match the claimed format. A WebM label on a
 * file that is really something else (an image, a script) is refused.
 */
export function checkDictationBytes(claimed: DictationFormat, bytes: Uint8Array): DictationFormat {
  trace("domain", "visit-dictation.ts › checkDictationBytes", `→ label says ${claimed}; does the file's own first bytes agree?`);
  const real = sniffAudioFormat(bytes);
  if (real !== claimed) throw new ValidationError("This file isn't a recording we can use.", { field: "audio" });
  return real;
}

/** "Dictation" setting per environment: off, test (test data only), on. */
export type DictationMode = "off" | "test" | "on";

// ---------- Module 2: speech to text ----------

/** File names (and so formats) the speech-to-text service accepts. */
export const DICTATION_FILE_EXTENSION: Record<DictationFormat, string> = { webm: "webm", mp4: "m4a", ogg: "ogg", wav: "wav" };

/**
 * Speech detection in the browser before anything is sent. Speech-to-text
 * models invent text when given silence or noise (tested 1 Dec 2026: silence
 * came back as "Weight: 55 lb" with a veterinary hint, and as random words
 * without one), so a recording with no speech in it is never sent.
 *   minLevel:    loudness (RMS, 0..1) that counts as someone speaking
 *   minVoicedMs: how much of the recording must reach that level
 */
export const DICTATION_SPEECH = { minLevel: 0.015, minVoicedMs: 500 } as const;

/** Whether the recording had enough speech-level sound to be worth sending. */
export function heardSpeech(voicedMs: number): boolean {
  return Number.isFinite(voicedMs) && voicedMs >= DICTATION_SPEECH.minVoicedMs;
}

/**
 * Cleans the text that came back: trims, tidies spaces, and keeps it within
 * the note limit. Null when nothing was understood (silence, noise).
 */
export function acceptTranscript(text: unknown, maxChars = 10_000): string | null {
  trace("domain", "visit-dictation.ts › acceptTranscript", `→ ${typeof text === "string" ? `${text.length} chars` : typeof text}: trim, tidy spaces, max ${maxChars} chars, needs a letter or digit`);
  if (typeof text !== "string") return null;
  const clean = text
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  if (!/[\p{L}\p{N}]/u.test(clean)) return null;
  return clean.length > maxChars ? clean.slice(0, maxChars).trimEnd() : clean;
}

/** Adds dictated text to what is already in the note box. */
export function appendDictation(existing: string, dictated: string, maxChars = 10_000): string {
  const base = existing.trimEnd();
  const joined = base ? `${base}${/[.!?:]$/.test(base) ? " " : ". "}${dictated}` : dictated;
  return joined.length > maxChars ? joined.slice(0, maxChars).trimEnd() : joined;
}
