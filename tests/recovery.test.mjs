import test from "node:test";
import assert from "node:assert/strict";
import { analyze, defaults, interpolate } from "../src/engine/signal.ts";
import { planWindow, summarizeFrames } from "../src/engine/windows.ts";

import { guidance } from "../src/engine/guidance.ts";
import {
  samplePatch,
  facialPatches,
  motionSpeed,
  checkLighting,
} from "../src/engine/regions.ts";

test("ten clean seconds supersede earlier repeated short interruptions", () => {
  const frames = scenario({ before: 17, gap: 0, after: 0 });
  for (const [i, f] of frames.entries())
    if (i < 180 && i % 15 < 7) f.reason = "Keep your head still";
  const r = analyze(frames);
  assert.ok(r.hr && Math.abs(r.hr - 75) < 1 && r.start > 6);
  assert.ok(r.missing < 0.01);
});

test("pixel sampling through fusion with moving dark edges, glare and RGB quantization", () => {
  let seed = 41;
  const noise = () =>
    ((seed = Math.imul(48271, seed) >>> 0) / 4294967296 - 0.5) * 2;
  const p = { x: 24, y: 24, rx: 20, ry: 17, cos: 1, sin: 0 };
  const data = new Uint8ClampedArray(48 * 48 * 4);
  for (const amplitude of [0, 0.2]) {
    const frames = scenario({ before: 12, gap: 0, after: 0 });
    for (const frame of frames) {
      const pulse = amplitude * Math.sin(frame.t * 2 * Math.PI * 1.25);
      frame.z = frame.z.map((_, roi) => {
        const edge =
          12 + Math.round(2 * Math.sin(frame.t * 2 * Math.PI * 1.8 + roi));
        for (let i = 0; i < 48 * 48; i++) {
          const j = i * 4,
            y = Math.floor(i / 48);
          if (y <= edge) {
            data[j] = 55;
            data[j + 1] = 48;
            data[j + 2] = 44;
          } else if (y === edge + 1) {
            data[j] = 235;
            data[j + 1] = 225;
            data[j + 2] = 210;
          } else {
            data[j] = 154 + 0.42 * pulse + noise();
            data[j + 1] = 110 + pulse + noise();
            data[j + 2] = 89 + 0.16 * pulse + noise();
          }
        }
        return samplePatch(data, 48, { ...p, x: 24 + noise() * 0.5 }).rgb;
      });
    }
    const r = analyze(frames);
    if (!amplitude) assert.equal(r.hr, null);
    else assert.ok(r.hr && Math.abs(r.hr - 75) < 1, r.reason);
  }
});
function scenario({
  before = 6,
  gap = 0.5,
  after = 5.5,
  hz = 1.25,
  next = hz,
  type = "motion",
} = {}) {
  return Array.from(
    { length: Math.round((before + gap + after) * 30) + 1 },
    (_, i) => {
      const t = i / 30,
        lost = t >= before && t < before + gap;
      const pulse = Math.sin(
        2 * Math.PI * t * (t >= before ? next : hz) + (t >= before ? 1.9 : 0),
      );
      return {
        t,
        x: 0.5,
        y: 0.5,
        z: [0, 1, 2].map((k) => [
          150 + 0.42 * pulse + k,
          100 + pulse,
          80 + 0.16 * pulse,
        ]),
        light: 110,
        motion: lost ? 0.3 : 0,
        reason: lost ? "Keep your head still" : "",
        recoverable: lost
          ? type === "motion"
            ? true
            : type === "multiple"
              ? false
              : undefined
          : undefined,
      };
    },
  );
}
test("recover a tracked interruption with independent sections and a phase shift", () => {
  const f = scenario();
  const r = analyze(f);
  assert.ok(r.recovery);
  assert.ok(
    r.hr && Math.abs(r.hr - 75) < 2,
    JSON.stringify([r.reason, r.hr, r.sqi]),
  );
  assert.ok(r.start > 6.5 && r.trace.length > 0);
  assert.ok(r.missing > 0.04);
  const d = summarizeFrames(f);
  assert.deepEqual(d.issues, [["Keep your head still", 15]]);
  assert.ok(d.maxGap > 0.5);
});
test("never reuse a pulse during a gap or before five new seconds", () => {
  const f = scenario({ before: 11, after: 4 });
  assert.equal(analyze(f).hr, null);
  assert.ok(planWindow(f).progress > 0.8);
  assert.equal(analyze(f.slice(0, 338)).hr, null);
  assert.equal(analyze(scenario({ before: 3, after: 7 })).hr, null);
});
test("require agreement across a break and reject contaminated or absent earlier data", () => {
  for (const frames of [
    scenario({ next: 1.8 }),
    scenario({ next: 0 }),
    scenario({ hz: 0, next: 1.3 }),
    scenario({ gap: 1 }),
    scenario({ type: "face loss" }),
    scenario({ type: "multiple", gap: 0.1 }),
    scenario().filter((f) => !f.reason),
  ]) {
    const r = analyze(frames);
    assert.equal(r.hr, null);
    assert.deepEqual(r.trace, []);
  }
});
test("restart with a fresh ten seconds after loss", () => {
  const f = scenario({ type: "face loss", after: 10.5 });
  const r = analyze(f);
  assert.ok(!r.recovery && r.hr && Math.abs(r.hr - 75) < 1);
  assert.ok(r.start > 6.5);
});
test("single method failures report their own rejection reason", () => {
  const frames = scenario({ before: 11, after: 0, gap: 0 });
  for (const f of frames) for (const rgb of f.z) rgb[1] = 100;
  const r = analyze(frames, { ...defaults, mode: "GREEN" });
  assert.equal(r.hr, null);
  assert.equal(r.reason, "Amplitude out of range");
  assert.deepEqual(interpolate([1, 2], [2, 3], [0, 1.5, 3]), [2, 2.5, 3]);
});
test("lighting advice and motion are independent, with resilience to single-point jitter", () => {
  const l = checkLighting([115, 105, 110], 236);
  assert.equal(l.lighting, "Backlit");
  assert.equal(l.reason, "");
  assert.match(guidance({ lighting: l.lighting }), /front/);
  assert.match(checkLighting([70, 70, 70], 210).reason, /background/);
  assert.equal(checkLighting([120, 120, 120], 130).lighting, "Even");
  const p = Array.from({ length: 478 }, () => ({ x: 0.5, y: 0.5 }));
  const altered = p.map((a) => ({ ...a }));
  altered[1].x += 0.02;
  assert.equal(motionSpeed(p, altered, 0.066), 0);
  assert.ok(
    motionSpeed(
      p,
      p.map((a) => ({ ...a, x: 0.53 })),
      0.066,
    ) > 0.16,
  );
  p[234].x = 0.25;
  p[454].x = 0.75;
  p[10].y = 0.15;
  p[9].y = 0.34;
  p[280].x = p[330].x = 0.65;
  p[50].x = p[101].x = 0.35;
  const patches = facialPatches(p, 640, 360);
  assert.ok(patches[1].y > 180 && patches[1].rx > 0.084 * 320);
  assert.ok(patches[0].ry < ((0.34 - 0.15) * 360) / 2);
});
test("robust patch suppresses rim and glare without inventing a signal on clipped pixels", () => {
  const p = { x: 24, y: 24, rx: 20, ry: 17, cos: 1, sin: 0 };
  const data = new Uint8ClampedArray(48 * 48 * 4);
  const base = [154, 111, 90];
  for (let i = 0; i < 48 * 48; i++) {
    const y = Math.floor(i / 48);
    data.set(
      [...(y < 14 ? [55, 48, 44] : y === 15 ? [235, 225, 210] : base), 255],
      i * 4,
    );
  }
  const result = samplePatch(data, 48, p);
  assert.ok(result.count > 500);
  assert.ok(result.rgb.every((v, i) => Math.abs(v - base[i]) < 0.01));
  assert.equal(samplePatch(data.fill(255), 48, p).rgb, null);
});
test("explain SQI penalty and preserve rejection of strong illumination fluctuations", () => {
  const f = scenario({ before: 12, gap: 0, after: 0 });
  for (const frame of f) frame.light += 40 * Math.sin(frame.t * 2);
  const r = analyze(f);
  assert.equal(r.hr, null);
  assert.match(guidance(f[0], r), /Light is changing/);
});
