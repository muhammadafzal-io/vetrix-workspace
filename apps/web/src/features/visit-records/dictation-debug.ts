// Browser-side flow log for dictation, for learning and debugging. Prints in
// the browser console (DevTools → Console, filter "[dictation]") during
// `pnpm dev` only: production builds replace NODE_ENV with "production" and
// drop these calls. The server half of the flow prints with FLOW_TRACE=1.

const ON = process.env.NODE_ENV === "development";
let t0 = 0;

/** One step. `restart` marks the start of a new dictation (resets the clock). */
export function dictationLog(step: string, data?: Record<string, unknown>, restart = false): void {
  if (!ON) return;
  if (restart || !t0) t0 = performance.now();
  const at = `+${Math.round(performance.now() - t0)} ms`.padStart(9);
  if (data) console.info(`%c[dictation]%c ${at}  ${step}`, "color:#0f766e;font-weight:700", "color:inherit", data);
  else console.info(`%c[dictation]%c ${at}  ${step}`, "color:#0f766e;font-weight:700", "color:inherit");
}
