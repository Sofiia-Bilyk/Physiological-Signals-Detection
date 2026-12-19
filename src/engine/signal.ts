import { planWindow, maxInterpolation } from "./windows.ts";
export type RGB = number[];
export type Frame = {
  t: number;
  z: (RGB | null)[];
  x: number;
  y: number;
  light: number;
  motion: number;
  reason: string;
  recoverable?: boolean;
  pixels?: number[];
  lighting?: string;
  background?: number;
};
export type Options = { mode: string; low: number; high: number };
export const defaults = { mode: "Fusion", low: 42, high: 180 };
type Factors = Record<string, number>;
export const mean = (a: number[]) =>
  a.reduce((s, v) => s + v, 0) / (a.length || 1);
const rms = (a: number[]) => Math.sqrt(mean(a.map((x) => x * x)));
const center = (a: number[]) => {
  const m = mean(a);
  return a.map((x) => x - m);
};
const sd = (a: number[]) => rms(center(a));
const norm = (a: number[]) => {
  const s = sd(a) || 1;
  return center(a).map((x) => x / s);
};
const clamp = (x: number) => Math.min(1, Math.max(0, x));
const median = (x: number[]) =>
  [...x].sort((a, b) => a - b)[x.length >> 1] || 0;
function corr(a: number[], b: number[]) {
  const y = norm(b);
  return mean(norm(a).map((v, i) => v * y[i]));
}
export const rate = 30;
export function interpolate(t: number[], values: number[], grid: number[]) {
  let j = 1;
  return grid.map((x) => {
    if (x <= t[0]) return values[0];
    if (x >= t[t.length - 1]) return values.at(-1)!;
    while (j < t.length - 1 && t[j] < x) j++;
    return (
      values[j - 1] +
      ((values[j] - values[j - 1]) * (x - t[j - 1])) / (t[j] - t[j - 1])
    );
  });
}
// Sliding, tapered overlap-add. Keep polarity consistent for GREEN and CHROM.
function project(rgb: RGB[], mode: string) {
  const out = rgb[0].map(() => 0),
    weights = [...out],
    size = 48;
  for (let i = 0; i + size <= out.length; i += 3) {
    const [r, g, b] = rgb.map((a) => {
      const w = a.slice(i, i + size),
        m = mean(w);
      return w.map((x) => x / m - 1);
    });
    const pos = mode === "POS";
    const x = r.map((v, j) => (pos ? g[j] - b[j] : 3 * v - 2 * g[j]));
    const y = r.map((v, j) =>
      pos ? g[j] + b[j] - 2 * v : 1.5 * v + g[j] - 1.5 * b[j],
    );
    const alpha = sd(x) / (sd(y) || 1);
    x.forEach((v, j) => {
      const w = Math.sin((Math.PI * (j + 0.5)) / size) ** 2;
      out[i + j] +=
        w *
        (mode === "GREEN" ? g[j] : pos ? v + alpha * y[j] : alpha * y[j] - v);
      weights[i + j] += w;
    });
  }
  return out.map((v, i) => v / (weights[i] || 1));
}
// Reflected boundaries, forward and reverse Butterworth sections.
function filter(a: number[], freq: number, high: boolean) {
  const k = Math.tan((Math.PI * freq) / rate),
    d = 1 + Math.SQRT2 * k + k * k;
  const b = (high ? 1 : k * k) / d,
    p = (2 * (k * k - 1)) / d,
    q = (1 - Math.SQRT2 * k + k * k) / d;
  function pass(x: number[]) {
    let u = 0,
      v = 0;
    return x.map((s, i) => {
      const y =
        b * (s + (high ? -2 : 2) * (x[i - 1] || 0) + (x[i - 2] || 0)) -
        p * u -
        q * v;
      v = u;
      u = y;
      return y;
    });
  }
  const padded = [
    ...a.slice(1, 61).reverse(),
    ...a,
    ...a.slice(-61, -1).reverse(),
  ];
  return pass(pass(padded).reverse()).reverse().slice(60, -60);
}
// Hann periodogram on a dense, limited frequency grid (one bpm spacing).
function power(a: number[], bpm: number) {
  const angle = (2 * Math.PI * bpm) / (60 * rate),
    c = Math.cos(angle),
    s = Math.sin(angle);
  let re = 0,
    im = 0,
    x = 1,
    y = 0;
  for (const v of a) {
    re += x * v;
    im += y * v;
    const next = x * c - y * s;
    y = x * s + y * c;
    x = next;
  }
  return re * re + im * im;
}
function taper(a: number[]) {
  return center(a).map(
    (v, i) => v * Math.sin((Math.PI * i) / (a.length - 1)) ** 2,
  );
}
function spectrum(a: number[], lo: number, hi: number) {
  const w = taper(a);
  return Array.from({ length: hi - lo + 1 }, (_, i) => power(w, lo + i));
}
const maxIndex = (p: number[]) => p.indexOf(Math.max(...p));
function periodicity(a: number[], bpm: number) {
  const lag = Math.round(1800 / bpm);
  return corr(a.slice(lag), a.slice(0, -lag));
}
function candidate(
  rgb: RGB[],
  mode: string,
  roi: number,
  opts: Options,
  noise: number[][],
) {
  return { ...estimatePulse(project(rgb, mode), opts, noise), mode, roi };
}
export function estimatePulse(
  raw: number[],
  opts = defaults,
  noise: number[][] = [],
) {
  const limit = 6 * median(raw.map(Math.abs));
  const filtered = filter(
    filter(
      raw.map((v) => Math.max(-limit, Math.min(limit, v))),
      opts.low / 60,
      true,
    ),
    opts.high / 60,
    false,
  ).slice(15, -15);
  const spec = spectrum(filtered, opts.low, opts.high);
  let idx = maxIndex(spec);
  const half = Math.round((idx + opts.low) / 2) - opts.low;
  if (
    half >= 0 &&
    spec[half] > 0.32 * spec[idx] &&
    periodicity(filtered, half + opts.low) >
      periodicity(filtered, idx + opts.low) + 0.08
  )
    idx = half;
  const bpm = idx + opts.low;
  const near = spec
    .filter((_, i) => Math.abs(i - idx) <= 8)
    .reduce((a, b) => a + b, 0);
  const concentration = near / (mean(spec) * spec.length || 1);
  const snr =
    10 * Math.log10((concentration + 1e-10) / (1 - concentration + 1e-10));
  const prominence =
    1 -
    Math.max(0, ...spec.filter((_, i) => Math.abs(i - idx) > 10)) /
      (spec[idx] || 1);
  const ac = periodicity(filtered, bpm);
  const artifact = noise.some(
    (n) =>
      n.length > 0 &&
      [bpm - 2, bpm, bpm + 2].some((f) => power(n, f) > 0.065 * n.length ** 2),
  );
  const amplitude = rms(filtered);
  const score = clamp(
    0.38 * concentration +
      0.24 * clamp(ac) +
      0.2 * prominence +
      0.18 * clamp((snr + 4) / 12),
  );
  const reason =
    amplitude < 0.00005 || amplitude > 0.04
      ? "Amplitude out of range"
      : artifact
        ? "Periodic motion or lighting"
        : ac < 0.42
          ? "Poor periodicity"
          : prominence < 0.35
            ? "Competing peaks"
            : concentration < 0.5
              ? "Broad spectrum"
              : "";
  return {
    bpm,
    snr,
    score,
    reason,
    raw,
    filtered,
    spec,
    concentration,
    ac,
    prominence,
    amplitude,
  };
}
function analyzeSection(frames: Frame[], opts: Options, previous?: number) {
  const end = frames.at(-1)!.t;
  const span = end - frames[0].t;
  const gaps = frames.slice(1).map((f, i) => f.t - frames[i].t);
  const dt = median(gaps) || 1 / 30;
  const fps = gaps.length / (span || 1);
  const missing = clamp(
    1 - (frames.filter((f) => !f.reason).length * dt) / (span + dt),
  );
  const timing = clamp(1 - (sd(gaps) / dt) * 0.3);
  const base = { fps, missing, time: end };
  const fail = (reason: string) => ({
    ...base,
    reason,
    hr: null,
    sqi: null,
    trace: [] as number[],
    list: [] as ReturnType<typeof candidate>[],
    selected: "",
    selectedRoi: -1,
    factors: {} as Factors,
    start: end,
  });
  if (frames.at(-1)!.reason) return fail(frames.at(-1)!.reason);
  if (fps < 15) return fail("Close other camera apps");
  if (missing > 0.1 || Math.max(...gaps) > maxInterpolation)
    return fail("Too many missing frames");
  const grid = Array.from(
    { length: Math.floor(span * rate) },
    (_, i) => frames[0].t + i / rate,
  );
  const valid = frames.filter((f) => !f.reason);
  if (
    valid.length < 2 ||
    valid[0].t - grid[0] > maxInterpolation ||
    valid.slice(1).some((f, i) => f.t - valid[i].t > maxInterpolation)
  )
    return fail("Tracking interrupted");
  const series = (k: "x" | "y" | "light") =>
    interpolate(
      valid.map((f) => f.t),
      valid.map((f) => f[k]),
      grid,
    );
  const light = series("light"),
    motion = mean(valid.map((f) => f.motion));
  const noise = [series("x"), series("y"), light].map((x, i) =>
    sd(x) > (i === 2 ? 1.2 : 0.0015) ? taper(norm(x)) : [],
  );
  const list: ReturnType<typeof candidate>[] = [];
  for (let roi = 0; roi < 3; roi++) {
    const good = valid.filter((f) => f.z[roi]);
    if (
      good.length < 0.9 * frames.length ||
      end - good.at(-1)!.t > 0.12 ||
      good[0].t - grid[0] > 0.3 ||
      good.slice(1).some((f, i) => f.t - good[i].t > maxInterpolation)
    )
      continue;
    const rgb = [0, 1, 2].map((c) =>
      interpolate(
        good.map((f) => f.t),
        good.map((f) => f.z[roi]![c]),
        grid,
      ),
    );
    for (const mode of ["POS", "CHROM", "GREEN"])
      list.push(candidate(rgb, mode, roi, opts, noise));
  }
  const auto = opts.mode === "Fusion";
  const eligible = list.filter((c) => auto || opts.mode === c.mode);
  const ok = eligible.filter((c) => !c.reason);
  const weight = (xs: typeof list) => xs.reduce((s, c) => s + c.score ** 2, 0);
  const groups = ok
    .map((c) => ok.filter((o) => Math.abs(c.bpm - o.bpm) <= 5))
    .sort((a, b) => weight(b) - weight(a));
  const group = groups[0] || [],
    regions = new Set(group.map((c) => c.roi)).size,
    methods = new Set(group.map((c) => c.mode)).size;
  if (!group.length)
    return {
      ...fail(
        eligible.length
          ? eligible.slice().sort((a, b) => b.score - a.score)[0].reason
          : "Keep cheeks and forehead visible",
      ),
      list,
    };
  const hr =
    group.reduce((s, c) => s + c.bpm * c.score ** 2, 0) / weight(group);
  const best = group.slice().sort((a, b) => b.score - a.score)[0];
  const jump = previous != null && Math.abs(previous - hr) > 12;
  const factors: Factors = {
    spectrum: mean(group.map((c) => c.score)),
    agreement:
      0.65 +
      (0.15 * regions) / 3 +
      0.1 * (auto ? methods / 3 : 1) +
      (0.1 * weight(group)) / weight(ok),
    timing,
    coverage: 1 - missing,
    motion: clamp(1 - motion * 4),
    lighting: clamp(1 - (sd(light) / mean(light)) * 3),
    continuity: jump ? 0.6 : 1,
  };
  const sqi = Math.round(Object.values(factors).reduce((s, v) => s * v, 100));
  const reason =
    regions < 2
      ? "Regions disagree"
      : auto && methods < 2
        ? "Algorithms disagree"
        : weight(group) < 0.6 * weight(ok)
          ? "Competing pulse rates"
          : jump
            ? "Unstable pulse rate"
            : sqi < 55
              ? "Weak pulse signal"
              : "";
  const waves = group.map((c) => {
    const sign = corr(c.filtered, best.filtered) < 0 ? -1 : 1;
    return norm(c.filtered).map((x) => x * sign * c.score ** 2);
  });
  // Interpolated dropouts can support a rate estimate, but must not
  // become apparent beats or exported pulse samples.
  const lastBreak = frames.findLastIndex(
    (f, i) =>
      f.reason ||
      (i > 0 && f.t - frames[i - 1].t > 0.1) ||
      group.some((c) => !f.z[c.roi]),
  );
  const trim =
    lastBreak < 0 ? 0 : Math.ceil((frames[lastBreak].t - frames[0].t) * rate);
  const trace = reason
    ? []
    : best.filtered
        .map(
          (_, i) =>
            (mean(waves.map((a) => a[i])) * waves.length) / weight(group),
        )
        .slice(trim);
  return {
    ...base,
    reason,
    sqi,
    hr: reason ? null : hr,
    trace,
    list,
    selected: best.mode,
    selectedRoi: best.roi,
    factors,
    start: grid[15] + trim / rate,
  };
}
export function analyze(input: Frame[], opts = defaults, previous?: number) {
  const plan = planWindow(input);
  const last = input.at(-1);
  const info = {
    progress: plan.progress,
    recovery: plan.recovery,
    seconds: plan.seconds,
  };
  const section = plan.current;
  if (!last || last.reason || plan.needed > 1e-6) {
    const span = section.length ? section.at(-1)!.t - section[0].t : 0;
    const reason =
      last?.reason ||
      (plan.recovery
        ? "Collecting after interruption"
        : "Collecting a 10 s window");
    return {
      ...info,
      reason,
      time: last?.t ?? 0,
      start: last?.t ?? 0,
      hr: null,
      sqi: null,
      fps: span ? (section.length - 1) / span : 0,
      missing: span ? clamp(1 - plan.seconds / span) : 1,
      selected: "",
      selectedRoi: -1,
      factors: {} as Factors,
      trace: [] as number[],
      list: [] as ReturnType<typeof candidate>[],
    };
  }
  const now = analyzeSection(section, opts, previous);
  if (!plan.recovery || !now.hr) return { ...now, ...info };
  const before = analyzeSection(plan.prior, opts);
  const span = last.t - plan.prior[0].t;
  const missing = clamp(1 - (plan.previousSeconds + plan.seconds) / span);
  const sqi = Math.round(
    Math.min(now.sqi ?? 0, before.sqi ?? 0) * (1 - plan.gap / span),
  );
  const reason =
    missing > 0.1
      ? "Too many missing frames"
      : !before.hr
        ? "Earlier section unreliable"
        : Math.abs(before.hr - now.hr) > 5
          ? "Pulse changed across interruption"
          : sqi < 55
            ? "Weak pulse signal"
            : "";
  return {
    ...now,
    ...info,
    missing,
    reason,
    sqi: before.hr ? sqi : null,
    hr: reason ? null : now.hr,
    trace: reason ? [] : now.trace,
  };
}
export type Result = ReturnType<typeof analyze>;
