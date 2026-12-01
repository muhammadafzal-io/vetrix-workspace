import { describe, expect, it } from "vitest";
import { ValidationError } from "./errors";
import { checkDictationBytes, checkDictationUpload, DICTATION_LIMITS, normalizeAudioType, sniffAudioFormat } from "./visit-dictation";

const bytesOf = (...parts: (number[] | string)[]) =>
  new Uint8Array(parts.flatMap((p) => (typeof p === "string" ? [...p].map((c) => c.charCodeAt(0)) : p)));

// The first bytes of real files of each kind.
const WEBM = bytesOf([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81]);
const MP4 = bytesOf([0, 0, 0, 0x20], "ftypM4A ");
const OGG = bytesOf("OggS", [0, 2, 0, 0]);
const WAV = bytesOf("RIFF", [0x24, 0x08, 0, 0], "WAVEfmt ");
const JPEG = bytesOf([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46]);

const ok = { contentType: "audio/webm;codecs=opus", size: 180_000, durationMs: 12_000 };

describe("dictation: recording types", () => {
  it("reads the format from the browser's type, ignoring codec details", () => {
    expect(normalizeAudioType("audio/webm;codecs=opus")).toBe("webm");
    expect(normalizeAudioType("Audio/MP4")).toBe("mp4");
    expect(normalizeAudioType("audio/ogg; codecs=opus")).toBe("ogg");
    expect(normalizeAudioType("audio/wav")).toBe("wav");
    expect(normalizeAudioType("image/jpeg")).toBeNull();
    expect(normalizeAudioType("")).toBeNull();
  });

  it("recognises real files by their first bytes", () => {
    expect(sniffAudioFormat(WEBM)).toBe("webm");
    expect(sniffAudioFormat(MP4)).toBe("mp4");
    expect(sniffAudioFormat(OGG)).toBe("ogg");
    expect(sniffAudioFormat(WAV)).toBe("wav");
    expect(sniffAudioFormat(JPEG)).toBeNull();
    expect(sniffAudioFormat(new Uint8Array())).toBeNull();
    expect(sniffAudioFormat(bytesOf("RIFF", [0, 0, 0, 0], "AVI "))).toBeNull(); // RIFF but a video, not WAVE
  });

  it("refuses a file whose bytes do not match its label", () => {
    expect(checkDictationBytes("webm", WEBM)).toBe("webm");
    expect(() => checkDictationBytes("webm", JPEG)).toThrow(ValidationError);
    expect(() => checkDictationBytes("webm", MP4)).toThrow(/isn't a recording/);
  });
});

describe("dictation: size and length", () => {
  it("accepts a normal recording", () => {
    expect(checkDictationUpload(ok)).toBe("webm");
  });

  it("refuses unsupported types", () => {
    expect(() => checkDictationUpload({ ...ok, contentType: "image/png" })).toThrow(/isn't supported/);
  });

  it("refuses empty and oversized files, at the exact limits", () => {
    expect(() => checkDictationUpload({ ...ok, size: DICTATION_LIMITS.minBytes - 1 })).toThrow(/empty/);
    expect(checkDictationUpload({ ...ok, size: DICTATION_LIMITS.minBytes })).toBe("webm");
    expect(checkDictationUpload({ ...ok, size: DICTATION_LIMITS.maxBytes })).toBe("webm");
    expect(() => checkDictationUpload({ ...ok, size: DICTATION_LIMITS.maxBytes + 1 })).toThrow(/too large/);
    expect(() => checkDictationUpload({ ...ok, size: Number.NaN })).toThrow(/empty/);
  });

  it("allows up to 5 minutes (with a few seconds of timer leeway)", () => {
    expect(checkDictationUpload({ ...ok, durationMs: 300_000 })).toBe("webm");
    expect(checkDictationUpload({ ...ok, durationMs: 305_000 })).toBe("webm");
    expect(() => checkDictationUpload({ ...ok, durationMs: 305_001 })).toThrow(/5 minutes/);
    expect(() => checkDictationUpload({ ...ok, durationMs: 0 })).toThrow(/5 minutes/);
    expect(() => checkDictationUpload({ ...ok, durationMs: Number.NaN })).toThrow(/5 minutes/);
  });
});

describe("dictation: speech to text", () => {
  it("sends only recordings with at least half a second of speech", async () => {
    const { heardSpeech } = await import("./visit-dictation");
    expect(heardSpeech(0)).toBe(false);
    expect(heardSpeech(499)).toBe(false);
    expect(heardSpeech(500)).toBe(true);
    expect(heardSpeech(Number.NaN)).toBe(false);
  });

  it("cleans the transcript and treats silence as nothing understood", async () => {
    const { acceptTranscript } = await import("./visit-dictation");
    expect(acceptTranscript("  Mild   redness between toes.\r\n\r\n\r\nRecheck in 2 weeks. ")).toBe("Mild redness between toes.\n\nRecheck in 2 weeks.");
    expect(acceptTranscript("")).toBeNull();
    expect(acceptTranscript(" ... ")).toBeNull();
    expect(acceptTranscript(undefined)).toBeNull();
    expect(acceptTranscript("a".repeat(20), 10)).toBe("a".repeat(10));
  });

  it("adds dictation after what is already typed", async () => {
    const { appendDictation } = await import("./visit-dictation");
    expect(appendDictation("", "Mild redness.")).toBe("Mild redness.");
    expect(appendDictation("LF paw", "Mild redness.")).toBe("LF paw. Mild redness.");
    expect(appendDictation("LF paw.  ", "Mild redness.")).toBe("LF paw. Mild redness.");
    expect(appendDictation("abc", "defgh", 6)).toBe("abc. d");
  });
});
