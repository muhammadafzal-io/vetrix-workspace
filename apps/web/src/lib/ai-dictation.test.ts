// Speech to text for dictation, with a fake OpenAI. Environment is set before
// the first getEnv() call (it is read once per process).
import { beforeAll, describe, expect, it } from "vitest";
import type { Logger } from "./logger";

beforeAll(() => {
  Object.assign(process.env, {
    REGISTRY_DATABASE_URL: "postgresql://u:p@localhost/registry",
    BETTER_AUTH_SECRET: "x".repeat(32),
    OPENAI_API_KEY: "test-key",
    OPENAI_TEXT_MODEL: "test-model",
  });
});

const webm = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 1, 2, 3, 4]);
const input = { bytes: webm, format: "webm" as const };

/** Records log lines so tests can check nothing said is logged. */
function memoryLog() {
  const lines: { level: string; message: string; fields?: Record<string, unknown> }[] = [];
  const at = (level: string) => (message: string, fields?: Record<string, unknown>) => void lines.push({ level, message, fields });
  const log: Logger = { debug: at("debug"), info: at("info"), warn: at("warn"), error: at("error"), child: () => log };
  return { log, lines };
}

/** A fake OpenAI answering each call with the next response in the list. */
function fakeOpenAi(...answers: (Response | Error)[]) {
  const calls: { url: string; form: FormData; auth: string | null }[] = [];
  const f = (async (url: string, init: RequestInit) => {
    calls.push({ url, form: init.body as FormData, auth: new Headers(init.headers).get("authorization") });
    const next = answers[Math.min(calls.length - 1, answers.length - 1)]!;
    if (next instanceof Error) throw next;
    return next.clone();
  }) as unknown as typeof fetch;
  return { f, calls };
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("transcribeAudio", () => {
  it("sends only the audio, model and language (no prompt), and returns cleaned text", async () => {
    const { transcribeAudio } = await import("./ai");
    const { log, lines } = memoryLog();
    const { f, calls } = fakeOpenAi(json({ text: "  Mild redness between the toes,   left front paw. " }));
    const r = await transcribeAudio(input, log, f, 0);
    expect(r).toEqual({ ok: true, text: "Mild redness between the toes, left front paw." });
    expect(calls).toHaveLength(1);
    const { url, form, auth } = calls[0]!;
    expect(url).toBe("https://api.openai.com/v1/audio/transcriptions");
    expect(auth).toBe("Bearer test-key");
    expect(form.get("model")).toBe("gpt-4o-transcribe");
    expect(form.get("language")).toBe("en");
    // No prompt: a veterinary hint made the model invent clinical text from silence.
    expect(form.get("prompt")).toBeNull();
    expect([...form.keys()].sort()).toEqual(["file", "language", "model", "response_format"]);
    const file = form.get("file") as File;
    expect(file.name).toBe("dictation.webm");
    expect(file.size).toBe(webm.length);
    // Logs carry counts, never the words.
    expect(JSON.stringify(lines)).not.toMatch(/redness|toes/);
  });

  it("tries once more after a busy, server or network error, then gives up", async () => {
    const { transcribeAudio } = await import("./ai");
    const retried = fakeOpenAi(json({ error: "busy" }, 429), json({ text: "Recheck in two weeks." }));
    expect(await transcribeAudio(input, memoryLog().log, retried.f, 0)).toEqual({ ok: true, text: "Recheck in two weeks." });
    expect(retried.calls).toHaveLength(2);

    const network = fakeOpenAi(new TypeError("fetch failed"), json({ text: "Weight stable." }));
    expect(await transcribeAudio(input, memoryLog().log, network.f, 0)).toEqual({ ok: true, text: "Weight stable." });

    const down = fakeOpenAi(json({}, 503));
    expect(await transcribeAudio(input, memoryLog().log, down.f, 0)).toEqual({ ok: false, reason: "failed" });
    expect(down.calls).toHaveLength(2); // two attempts, never more
  });

  it("does not retry answers that will not change", async () => {
    const { transcribeAudio } = await import("./ai");
    const bad = fakeOpenAi(json({ error: "bad audio" }, 400));
    expect(await transcribeAudio(input, memoryLog().log, bad.f, 0)).toEqual({ ok: false, reason: "unclear" });
    expect(bad.calls).toHaveLength(1);

    const key = fakeOpenAi(json({ error: "bad key" }, 401));
    expect(await transcribeAudio(input, memoryLog().log, key.f, 0)).toEqual({ ok: false, reason: "failed" });
    expect(key.calls).toHaveLength(1);
  });

  it("treats silence (no words) as unclear", async () => {
    const { transcribeAudio } = await import("./ai");
    const { f } = fakeOpenAi(json({ text: " … " }));
    expect(await transcribeAudio(input, memoryLog().log, f, 0)).toEqual({ ok: false, reason: "unclear" });
  });
});
