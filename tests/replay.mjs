// Local-only replay. Never executes code from the input session.
import { readFileSync } from "node:fs";
import { RateTracker, rolling } from "../src/engine/rolling.ts";
import { defaults, methods } from "../src/engine/signal.ts";
import { coverage, compareMethods } from "../src/validation.ts";
const [file, ref] = process.argv.slice(2);
if (!file)
  throw Error(
    "Pass the research inputs JSON path, then an optional reference CSV path",
  );
const { version, inputs, updates, settings } = JSON.parse(
  readFileSync(file, "utf8"),
);
if (
  version !== 2 ||
  !Array.isArray(inputs) ||
  !Array.isArray(updates) ||
  !inputs.length ||
  inputs.length > 36000
)
  throw Error("Expected PulseLab v2 research inputs");
let frames = [],
  generation,
  idx = 0,
  last = -Infinity;
const tracker = new RateTracker(),
  rows = [];
for (const [index, t] of updates.entries()) {
  if (!Number.isFinite(t) || t <= last) throw Error("Nonmonotonic updates");
  last = t;
  if (t > inputs.at(-1).frame.t) break;
  while (idx < inputs.length && inputs[idx].frame.t <= t) {
    const entry = inputs[idx++];
    if (generation !== entry.generation) {
      tracker.reset();
      frames = [];
      generation = entry.generation;
    }
    if (
      !Number.isFinite(entry.frame.t) ||
      entry.frame.t <= (frames.at(-1)?.t ?? -Infinity)
    )
      throw Error("Nonmonotonic frames");
    frames.push(entry.frame);
  }
  frames = frames.filter((f) => f.t >= t - 30);
  if (frames.at(-1)?.t !== t) {
    tracker.reset();
    rows.push({ time_s: t, hr_bpm: null, reason: "No frame" });
    continue;
  }
  const opts = settings?.[index] ?? defaults;
  const mode = process.env.PULSELAB_MODE || opts.mode;
  if (
    !["Fusion", ...methods].includes(mode) ||
    !Number.isInteger(opts.low) ||
    opts.low < 36 ||
    opts.low > 90 ||
    !Number.isInteger(opts.high) ||
    opts.high < 120 ||
    opts.high > 210
  )
    throw Error("Invalid pulse range or extraction method");
  const correction =
    process.env.PULSELAB_CORRECTION == null
      ? opts.correction !== false
      : process.env.PULSELAB_CORRECTION !== "off";
  const out = rolling(
    frames,
    { low: opts.low, high: opts.high, mode, correction },
    tracker,
  );
  const row = {
    time_s: t,
    hr_bpm: out.hr,
    reason: out.reason,
    classical_bpm: out.hr,
  };
  for (const [key, value] of Object.entries(out.comparisons))
    row[key + "_bpm"] = value;
  rows.push(row);
}
console.log(coverage(rows));
if (ref) console.log(compareMethods(rows, readFileSync(ref, "utf8")));
