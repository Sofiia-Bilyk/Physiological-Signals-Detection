import test from "node:test";
import assert from "node:assert/strict";
import { assessFace, samplePatch } from "../src/engine/regions.ts";
import { analyze, methods, defaults } from "../src/engine/signal.ts";
import { rolling, RateTracker } from "../src/engine/rolling.ts";
import { compensate } from "../src/engine/projections.ts";
import { compareMethods } from "../src/validation.ts";
import {
  hybridRate,
  neuralRate,
  prepareClip,
  stride,
} from "../src/engine/neural.ts";

function frames(seconds = 12, bpm = 75) {
  let seed = 17;
  function noise() {
    return ((seed = Math.imul(48271, seed) >>> 0) / 4294967296 - 0.5) * 0.05;
  }
  return Array.from({ length: seconds * 30 + 1 }, (_, i) => {
    const t = i / 30,
      p = Math.sin((t * bpm * Math.PI) / 30);
    const tiles = [0, 1, 2].map((k) =>
      Array.from({ length: 6 }, (_, j) => [
        151 + k + 0.38 * p + noise(),
        103 + p + noise() + (j === 0 ? 8 * Math.sin(13 * t) : 0),
        84 + 0.15 * p + noise(),
      ]),
    );
    return {
      x: 0.71,
      y: 0.51,
      light: 122,
      motion: 0.003,
      t,
      reason: "",
      tiles,
      z: tiles.map((a) => a[2]),
    };
  });
}
test("off-center position alone cannot interrupt acquisition, even with one excluded region", () => {
  const a = assessFace(0.73, 0.52, 0.5, 0.05, 0.1, 0.58, "", 0.04, 2);
  assert.equal(a.offCenter, true);
  assert.equal(a.reason, "");
  assert.ok(assessFace(0.73, 0.52, 0.5, 0.05, 0.1, 0.58, "", 0.04, 1).reason);
  assert.ok(assessFace(0.73, 0.52, 0.5, 0.05, 0.1, 0.58, "", 0.25, 3).reason);
  assert.ok(
    assessFace(0.73, 0.52, 0.5, 0.05, 0.1, 0.58, "Too bright", 0.01, 3).reason,
  );
});
test("six cells per zone reject local clipping without losing the other cells", () => {
  const arr = new Uint8ClampedArray(80 * 80 * 4);
  for (let y = 0; y < 80; y++)
    for (let x = 0; x < 80; x++)
      arr.set(
        x < 29 && y < 40 ? [255, 255, 255, 255] : [150, 110, 90, 255],
        (80 * y + x) * 4,
      );
  const a = samplePatch(arr, 80, {
    x: 40,
    y: 40,
    rx: 32,
    ry: 32,
    cos: 1,
    sin: 0,
  });
  assert.equal(a.tiles.length, 6);
  assert.equal(a.tiles[0], null);
  assert.equal(a.tiles.filter(Boolean).length, 5);
});
test("the 18-patch pipeline excludes oscillating contamination and supports each mode", () => {
  for (const mode of [...methods, "Fusion"]) {
    const r = analyze(frames(), { ...defaults, mode });
    assert.ok(
      r.hr && Math.abs(r.hr - 75) < 2,
      mode + " " + r.reason + " " + r.hr,
    );
    assert.ok(
      r.patchWeights.every((zone) => zone.length === 6 && zone[0] === 0),
    );
  }
});
test("motion correction reduces known correlated noise and preserves the mean", () => {
  const x = Array.from({ length: 300 }, (_, i) =>
    Math.sin((2 * Math.PI * i) / 30),
  );
  const y = x.map((v, i) => 123 + v * 2 + Math.cos((2 * Math.PI * i) / 20));
  const [z] = compensate([y], [x]);
  const cov = (a) => a.reduce((s, v, i) => s + v * x[i], 0);
  assert.ok(Math.abs(cov(z) / cov(y) - 0.2) < 1e-6);
  assert.ok(Math.abs(z.reduce((s, v) => s + v) / z.length - 123) < 1e-6);
});
test("rolling windows agree on clean data and never extrapolate through tracking loss", () => {
  const tracker = new RateTracker(),
    f = frames(30);
  const r = rolling(f, defaults, tracker);
  assert.equal(r.windows.length, 3);
  assert.equal(r.confirmed, true);
  assert.ok(r.sqi <= 100 && r.factors.agreement <= 1);
  assert.ok(Math.abs(r.hr - 75) < 1);
  const lost = rolling(
    [...f, { ...f.at(-1), t: 30.1, reason: "lost" }],
    defaults,
    tracker,
  );
  assert.equal(lost.hr, null);
  assert.deepEqual(lost.trace, []);
});
test("several short omissions still allow ten supported seconds without bridging a long gap", () => {
  const f = frames(18);
  for (const i of [270, 330, 390, 450, 510]) {
    f[i].reason = "Keep your head still";
    f[i].recoverable = true;
  }
  const out = rolling(f);
  assert.ok(out.windows[0].seconds >= 10 && out.windows[0].seconds < 12);
  assert.ok(Math.abs(out.hr - 75) < 1);
});
test("Kalman tracker holds no display value during gaps and requires repeated evidence for jumps", () => {
  const k = new RateTracker();
  assert.equal(k.observe(10, 75, 80), 75);
  const rate = k.observe(11, 78, 80);
  assert.ok(rate > 75 && rate < 78);
  assert.equal(k.observe(12, null, null), null);
  assert.equal(k.observe(13, 118, 75), null);
  assert.equal(k.observe(14, 119, 75), 119);
  assert.equal(k.observe(20, 75, 75), 75);
});
test("model preparation, missing input and stale predictions fail safely", () => {
  const x = Array.from({ length: 11 }, () => new Uint8Array(stride).fill(110));
  assert.ok(prepareClip(x, "EfficientPhys").every((v) => v === 0));
  assert.equal(prepareClip(x, "TSCAN").length, 20 * stride);
  assert.equal(neuralRate([], defaults).hr, null);
  assert.equal(
    neuralRate(
      Array.from({ length: 330 }, (_, i) => ({ t: i / 30, v: 0 })),
      defaults,
    ).hr,
    null,
  );
  const model = { TSCAN: { time: 10, hr: 74 } };
  assert.equal(hybridRate(75, 10, ["TSCAN"], model), 75);
  assert.equal(hybridRate(75, 11, ["TSCAN"], model), null);
  assert.equal(hybridRate(90, 10, ["TSCAN"], model), null);
  assert.equal(hybridRate(75, 10, ["TSCAN", "EfficientPhys"], model), null);
  assert.equal(hybridRate(null, 10, ["TSCAN"], model), null);
});
test("paired sensor comparison uses an identical subset and clock offset", () => {
  const rows = [70, 72, 77].map((h, i) => ({
    time_s: i,
    hr_bpm: h,
    classical_bpm: h,
    tscan_bpm: i ? 74 : null,
    reason: "",
  }));
  const v = compareMethods(rows, "time_s,hr_bpm\n3,70\n4,73\n5,76", 3);
  const ts = v.comparisons.find((x) => x.name === "tscan");
  assert.equal(v.main.Matched, 3);
  assert.equal(v.main["Elapsed (s)"], 2);
  assert.equal(v.main["Acquisition (s)"], 0);
  assert.equal(ts.matched, 2);
  assert.equal(ts.mae, 1.5);
  assert.equal(ts.baseline, 1);
});
