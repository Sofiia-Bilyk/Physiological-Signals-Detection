import test from "node:test";
import assert from "node:assert/strict";
import { analyze, defaults } from "../src/engine/signal.ts";
import { secondary } from "../src/engine/secondary.ts";
import { validate } from "../src/validation.ts";
function input(bpm, amp = 1) {
  let seed = 42;
  const noise = () => (seed = Math.imul(48271, seed) >>> 0) / 4294967296 - 0.5;
  return Array.from({ length: 390 }, (_, i) => {
    const t = i / 30 + 0.004 * noise();
    const pulse =
      amp *
      (Math.sin((2 * Math.PI * t * bpm) / 60) +
        0.22 * Math.cos((4 * Math.PI * t * bpm) / 60));
    return {
      t,
      x: 0.5,
      y: 0.5,
      z: [0, 1, 2].map((k) => [
        150 + 0.42 * pulse + 0.1 * noise() + k,
        100 + pulse + 0.1 * noise(),
        80 + 0.16 * pulse + 0.1 * noise(),
      ]),
      motion: 0,
      light: 105,
      reason: "",
    };
  });
}
for (const mode of ["Fusion", "POS", "CHROM", "GREEN"])
  test(mode + " jittered pulse", () => {
    for (const bpm of [48, 72, 101, 145, 174]) {
      const r = analyze(input(bpm), { ...defaults, mode });
      assert.ok(
        r.hr && Math.abs(r.hr - bpm) <= 1,
        JSON.stringify([bpm, r.hr, r.reason]),
      );
      assert.ok(r.trace.every(Number.isFinite));
    }
  });
test("no pulse, tracking loss, periodic motion, missing block and disagreement", () => {
  for (const a of [
    input(0, 0),
    input(72).map((f) => ({ ...f, reason: "lost" })),
    input(72).map((f) => ({
      ...f,
      x: 0.5 + 0.01 * Math.sin(f.t * 2 * Math.PI * 1.2),
    })),
    input(72).filter((f) => f.t < 5 || f.t > 6),
    input(72).map((f) => ({ ...f, z: [f.z[0], null, null] })),
  ])
    assert.equal(analyze(a).hr, null);
});
test("brief interruption preserves calibration", () =>
  assert.ok(analyze(input(75).filter((f) => f.t < 4 || f.t > 4.1)).hr));
test("secondary gated by duration and quality", () => {
  const points = Array.from({ length: 1800 }, (_, i) => {
    const t = i / 30;
    return {
      t,
      v:
        (1 + 0.16 * Math.sin((t * Math.PI) / 2)) *
        Math.cos(t * 2 * Math.PI * 1.3 + 0.18 * Math.cos((t * Math.PI) / 2)),
    };
  });
  const r = analyze(input(78));
  assert.equal(secondary(points.slice(0, 450), r).rmssd, null);
  assert.equal(secondary(points, { ...r, sqi: 58 }).rr, null);
  const s = secondary(points, r);
  assert.ok(s.rmssd > 0 && s.sdnn > 0);
  assert.equal(s.rr, 15);
});
test("paired reference metrics and gaps", () => {
  const v = validate(
    [null, 72, null, 78].map((hr_bpm, time_s) => ({ hr_bpm, time_s })),
    "time_s,hr_bpm\n1,70\n3,80",
  );
  assert.equal(v.MAE, 2);
  assert.equal(v.RMSE, 2);
  assert.equal(v.Bias, 0);
  assert.equal(v["Pearson r"], 1);
  assert.equal(v["Valid %"], 50);
  assert.equal(v["Mean recovery (s)"], 1);
  assert.throws(() => validate([], "time_s,hr_bpm\n0,70\n0,80"));
});
