import { mean, interpolate, rate, type Result } from "./signal.ts";
export const empty = {
  interval: null as number | null,
  rmssd: null as number | null,
  sdnn: null as number | null,
  rr: null as number | null,
  regularity: null as number | null,
  resp: [] as number[],
  beats: [] as { t: number; ms: number; amp: number }[],
};
export type Point = { t: number; v: number };
function rhythms(a: number[]) {
  const powers = Array.from({ length: 25 }, (_, i) => {
    let x = 0,
      y = 0;
    const m = mean(a);
    a.forEach((n, j) => {
      const angle = (2 * Math.PI * j * (6 + i)) / 240,
        v = (n - m) * Math.sin((Math.PI * j) / a.length) ** 2;
      x += v * Math.cos(angle);
      y += v * Math.sin(angle);
    });
    return x * x + y * y;
  });
  const k = powers.indexOf(Math.max(...powers));
  return {
    rr: k + 6,
    q:
      powers.slice(Math.max(0, k - 2), k + 3).reduce((a, b) => a + b, 0) /
      (mean(powers) * powers.length || 1),
  };
}
export function secondary(points: Point[], r: Result): typeof empty {
  if (
    !r.hr ||
    !r.sqi ||
    r.sqi < 75 ||
    r.fps < 24 ||
    r.missing > 0.025 ||
    points.length < rate * 10
  )
    return empty;
  const expected = 60 / r.hr;
  const peaks: Point[] = [];
  for (let i = 1; i < points.length - 1; i++) {
    const { v, t } = points[i],
      a = points[i - 1].v,
      b = points[i + 1].v;
    if (v < 0.35 || a >= v || b > v) continue;
    const p = { v, t: t + (0.5 * (a - b)) / (a - 2 * v + b) / rate };
    const last = peaks.at(-1);
    if (last && t - last.t < 0.6 * expected) {
      if (last.v < v) peaks[peaks.length - 1] = p;
    } else peaks.push(p);
  }
  if (!peaks.length || points.at(-1)!.t - peaks.at(-1)!.t > 1.5 * expected)
    return empty;
  const beats = peaks
    .slice(1)
    .map(({ t, v }, i) => ({ t, amp: v, ms: 1000 * (t - peaks[i].t) }));
  const bad = beats.findLastIndex(
    (b, i) =>
      Math.abs(b.ms / 1000 / expected - 1) > 0.25 ||
      (i > 0 && Math.abs(b.ms / beats[i - 1].ms - 1) > 0.25),
  );
  const clean = beats.slice(bad + 1);
  if (clean.length < 6) return empty;
  const out = { ...empty, beats: clean, interval: clean.at(-1)!.ms };
  const duration = clean.at(-1)!.t - clean[0].t;
  if (duration < 30) return out;
  const ms = clean.map((b) => b.ms),
    m = mean(ms);
  out.rmssd = Math.sqrt(mean(ms.slice(1).map((x, i) => (x - ms[i]) ** 2)));
  out.sdnn = Math.sqrt(
    ms.reduce((s, x) => s + (x - m) ** 2, 0) / (ms.length - 1),
  );
  if (duration >= 45 && out.sdnn >= 10) {
    const ts = clean.map((b) => b.t),
      grid = Array.from(
        { length: Math.floor(duration * 4) },
        (_, i) => ts[0] + i / 4,
      );
    const mod = interpolate(ts, ms, grid);
    const a = rhythms(mod),
      b = rhythms(
        interpolate(
          ts,
          clean.map((b) => b.amp),
          grid,
        ),
      );
    if (
      Math.abs(a.rr - b.rr) <= 1 &&
      Math.min(a.q, b.q) > 0.65 &&
      a.rr < 0.45 * r.hr
    ) {
      out.rr = a.rr;
      out.regularity = Math.round(100 * a.q);
      out.resp = mod.map((x) => x - m);
    }
  }
  return out;
}
