// AI scribe note draft (Module 4), with a fake OpenAI. Environment is set
// before the first getEnv() call (it is read once per process).
import { beforeAll, describe, expect, it } from "vitest";
import type { ScribeItem } from "@vetrix/domain";
import type { Logger } from "./logger";

beforeAll(() => {
  Object.assign(process.env, {
    REGISTRY_DATABASE_URL: "postgresql://u:p@localhost/registry",
    BETTER_AUTH_SECRET: "x".repeat(32),
    OPENAI_API_KEY: "test-key",
    OPENAI_TEXT_MODEL: "test-model",
  });
});

function memoryLog() {
  const lines: { message: string; fields?: Record<string, unknown> }[] = [];
  const at = (message: string, fields?: Record<string, unknown>) => void lines.push({ message, fields });
  const log: Logger = { debug: at, info: at, warn: at, error: at, child: () => log };
  return { log, lines };
}

const items: ScribeItem[] = [
  { key: "D", kind: "dictation", label: "Dictation", text: "Ears look better, continue the drops. Recheck in 2 weeks.", source: null },
  { key: "H1", kind: "history", label: "Past prescription, 2026-11-10", text: "2026-11-10: Surolan · 5 drops · twice daily", source: { table: "visit_prescriptions", id: "p1" } },
];

function fakeOpenAi(content: unknown) {
  const bodies: Record<string, unknown>[] = [];
  const f = (async (_url: string, init: RequestInit) => {
    bodies.push(JSON.parse(String(init.body)));
    return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(content) } }] }), { status: 200 });
  }) as unknown as typeof fetch;
  return { f, bodies };
}

describe("draftConsultationNote", () => {
  it("sends the cited items with a strict schema, keeps checked lines and logs counts only", async () => {
    const { draftConsultationNote } = await import("./ai");
    const { log, lines } = memoryLog();
    const { f, bodies } = fakeOpenAi({
      lines: [
        { section: "assessment", text: "Ears look better.", sources: ["D"] },
        { section: "plan", text: "Continue Surolan 5 drops twice daily.", sources: ["D"] },
      ],
    });
    const r = await draftConsultationNote(items, 0, log, f);
    expect(r).toMatchObject({ ok: true, source: "ai", draft: { removed: 1, sections: { assessment: [{ text: "Ears look better." }], plan: [] } } });
    const body = bodies[0] as { prompt_cache_key: string; response_format: { json_schema: { strict: boolean } }; messages: { content: string }[] };
    expect(body.prompt_cache_key).toBe("vetrix-visit-scribe");
    expect(body.response_format.json_schema.strict).toBe(true);
    expect(body.messages[1]!.content).toContain("[H1] Past prescription, 2026-11-10");
    expect(JSON.stringify(lines)).not.toMatch(/Ears|Surolan/);
  });

  it("says nothing usable when every line adds something", async () => {
    const { draftConsultationNote } = await import("./ai");
    const { f } = fakeOpenAi({ lines: [{ section: "plan", text: "Give 10 mg meloxicam.", sources: ["D"] }] });
    expect(await draftConsultationNote(items, 0, memoryLog().log, f)).toEqual({ ok: false, reason: "nothing_usable" });
  });
});
