import {
  analyze,
  defaults,
  type Frame,
  type Options,
  type Result,
} from "./signal.ts";
import { minSeconds, planWindow } from "./windows.ts";

// A random-walk Kalman filter consolidates accepted observations only.
// A rejected interval has no estimate, even while we retain a short prior.
export class RateTracker {
  value?: number;
  variance = 9;
  time = -Infinity;
  pending?: { value: number; t: number };
  reset() {
    this.time = -Infinity;
    this.value = undefined;
    this.variance = 9;
    this.pending = undefined;
  }
  observe(t: number, rate: number | null, sqi: number | null) {
    if (t - this.time > 4 || t <= this.time) this.reset();
    if (rate == null || !sqi) return null;
    if (this.value != null && Math.abs(rate - this.value) > 12) {
      if (
        !this.pending ||
        t - this.pending.t > 1.6 ||
        Math.abs(rate - this.pending.value) > 4
      ) {
        this.pending = { value: rate, t };
        return null;
      }
      this.reset();
    }
    if (this.value == null) this.value = rate;
    else {
      const p = this.variance + 4 * (t - this.time);
      const measurementNoise = 2 + 12 * (1 - sqi / 100);
      const k = p / (p + measurementNoise);
      this.value += k * (rate - this.value);
      this.variance = (1 - k) * p;
    }
    this.pending = undefined;
    this.time = t;
    return this.value;
  }
}
function supports(r: Result, bpm: number, mode: string) {
  const agreed = r.list.filter(
    (c) =>
      !c.reason &&
      (c.mode === mode || mode === "Fusion") &&
      Math.abs(c.bpm - bpm) <= 5,
  );
  return (
    new Set(agreed.map((c) => c.roi)).size >= 2 &&
    (mode !== "Fusion" || new Set(agreed.map((c) => c.mode)).size >= 2)
  );
}
export function rolling(
  frames: Frame[],
  opts: Options = defaults,
  tracker = new RateTracker(),
) {
  const end = frames.at(-1)?.t ?? 0;
  const plan = planWindow(frames);
  // Up to 250 ms allowance for a fractional sample at each window boundary.
  const recent = (s: number) => frames.filter((f) => f.t >= end - s - 0.25);
  const medium = analyze(recent(18), opts);
  let short =
    medium.seconds > 10.25 && !medium.recovery
      ? analyze(recent(10), opts)
      : medium;
  // Isolated rejected frames can leave the short window a few samples shy.
  // Extend by time only, before looking at any candidate rate. The same gap,
  // missingness, tracking and spectral checks still apply.
  if (
    short !== medium &&
    !short.recovery &&
    short.seconds < minSeconds &&
    short.progress < 1
  )
    short = analyze(recent(minSeconds / 0.9), opts);
  const long = plan.seconds >= 29.9 ? analyze(frames, opts) : undefined;
  const windows = [...new Set([short, medium, long])]
    .filter((r): r is Result => !!r)
    .map((r) => ({
      seconds: r.seconds,
      hr: r.hr,
      reason: r.reason,
      sqi: r.sqi,
    }));
  let chosen = medium,
    conflict = "";
  if (!medium.recovery && short !== medium) {
    if (short.hr && medium.hr && Math.abs(short.hr - medium.hr) > 6) {
      conflict = "Analysis windows disagree";
    } else if (short.hr && !medium.hr) chosen = short;
    else if (!short.hr && medium.hr && !supports(short, medium.hr, opts.mode))
      chosen = short;
    if (
      !short.hr &&
      !medium.hr &&
      long?.hr &&
      supports(short, long.hr, opts.mode) &&
      supports(medium, long.hr, opts.mode)
    )
      chosen = long;
  }
  // A separate 30 s observation can confirm an accepted recent rate.
  const raw = conflict ? null : chosen.hr;
  const hr = tracker.observe(end, raw, chosen.sqi);
  const confirmed = !!(
    hr &&
    long?.hr &&
    chosen.hr &&
    chosen !== long &&
    Math.abs(chosen.hr - long.hr) <= 5
  );
  return {
    ...chosen,
    hr,
    raw,
    windows,
    confirmed,
    trace: hr ? chosen.trace : [],
    reason: conflict || (raw && !hr ? "Unstable pulse rate" : chosen.reason),
  };
}
export type RollingResult = ReturnType<typeof rolling>;
