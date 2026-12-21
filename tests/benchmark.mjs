// Accelerated, deterministic synthetic workload. No camera, no neural inputs.
import { rolling, RateTracker } from "../src/engine/rolling.ts";
import { assessFace } from "../src/engine/regions.ts";
import { compareMethods, validate } from "../src/validation.ts";
import { defaults } from "../src/engine/signal.ts";
const baseline = process.argv.includes("--baseline")
  ? await import("../.qa/v1/signal.ts")
  : null;
let seed = 799;
const noise = () => (seed = Math.imul(seed, 48271) >>> 0) / 4294967296 - 0.5;
const tracker = new RateTracker(),
  frames = [],
  prior = [],
  rows = [],
  old = [],
  ref = ["time_s,hr_bpm"],
  latencies = [];
let phase = 0,
  previous;
for (let i = 0; i <= 18000; i++) {
  const t = i / 30,
    rate = 74 + 6 * Math.sin(t * 0.033) + 2 * Math.sin(t * 0.089);
  phase += (2 * Math.PI * rate) / 1800;
  const pulse = 0.19 * (Math.sin(phase) + 0.15 * Math.cos(2 * phase));
  const motion = t % 120 >= 59.9 && t % 120 < 60.4;
  const x = 0.5 + 0.19 * Math.sin(t * 0.05) + 0.0003 * noise();
  const illumination = 1 + 0.012 * Math.sin(t * 1.7);
  const tiles = [0, 1, 2].map((k) =>
    Array.from({ length: 6 }, (_, j) => {
      const reflection = j === 1 && t % 25 < 8 ? 1.5 * Math.sin(t * 11 + k) : 0;
      return [
        illumination * (154 + k) + 0.4 * pulse + 0.48 * noise(),
        illumination * 110 + pulse + 0.48 * noise() + reflection,
        illumination * 90 + 0.15 * pulse + 0.48 * noise(),
      ];
    }),
  );
  const z = tiles.map((region) =>
    [0, 1, 2].map((c) => region.reduce((s, v) => s + v[c], 0) / 6),
  );
  const quality = assessFace(
    x,
    0.5,
    0.6,
    0,
    0,
    0.6,
    "",
    motion ? 0.3 : 0.008,
    3,
  );
  const frame = {
    ...quality,
    t,
    x,
    y: 0.5,
    z,
    tiles,
    light: 115 * illumination,
    motion: motion ? 0.3 : 0.008,
    recoverable: motion,
    background: 140 * illumination,
  };
  frames.push(frame);
  if (frames.length > 901) frames.shift();
  prior.push({
    ...frame,
    reason: quality.offCenter ? "Center your face in the guide" : frame.reason,
    recoverable: quality.offCenter ? undefined : frame.recoverable,
  });
  if (prior.length > 541) prior.shift();
  if (!i || i % 30) continue;
  const start = performance.now(),
    result = rolling(frames, defaults, tracker);
  latencies.push(performance.now() - start);
  const info = {
    time_s: t,
    hr_bpm: result.hr,
    reason: result.reason,
    classical_bpm: result.hr,
  };
  for (const [k, v] of Object.entries(result.comparisons)) info[k + "_bpm"] = v;
  rows.push(info);
  ref.push(t + "," + rate);
  if (baseline) {
    const b = baseline.analyze(prior, defaults, previous);
    previous = b.hr ?? undefined;
    old.push({ time_s: t, hr_bpm: b.hr, reason: b.reason });
  }
}
const csv = ref.join("\n");
if (old.length) {
  console.log("v1 on same synthetic timestamps", validate(old, csv));
  const shared = (_, i) => rows[i].hr_bpm != null && old[i].hr_bpm != null;
  const a = validate(old.filter(shared), csv);
  const b = validate(rows.filter(shared), csv);
  console.log("Paired synthetic comparison", {
    shared: a.Matched,
    v1MAE: a.MAE,
    v2MAE: b.MAE,
  });
}
const summary = compareMethods(rows, csv);
console.log("v2 synthetic", summary.main);
console.table(
  summary.comparisons
    .filter((c) => c.all)
    .map((c) => ({ name: c.name, valid: c.coverage, mae: c.all.MAE })),
);
console.log(
  "Processing ms, median and p95",
  latencies.sort((a, b) => a - b)[300],
  latencies[570],
);
