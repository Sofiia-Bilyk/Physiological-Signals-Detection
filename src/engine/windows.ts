import type { Frame } from "./signal.ts";

export const windowSeconds = 30;
export const minSeconds = 10;
export const maxInterpolation = 0.35;
const maxBreak = 0.8;
const halfWindow = minSeconds / 2;

// Accumulate time actually supported by samples. A missing frame cannot
// contribute the elapsed time of a camera stall to the calibration bar.
export function usableSeconds(frames: Frame[]) {
  let seconds = 0;
  for (let i = 1; i < frames.length; i++) {
    if (!frames[i].reason && !frames[i - 1].reason)
      seconds += Math.min(0.1, frames[i].t - frames[i - 1].t);
  }
  return seconds;
}

export function planWindow(input: Frame[]) {
  const end = input.at(-1)?.t ?? 0;
  const frames = input.filter((f) => end - f.t <= windowSeconds);
  let start = -1,
    last = -1,
    prior: Frame[] = [],
    gap = 0;
  let canRecover = true;
  let hardBreak = false;
  for (let i = 0; i < frames.length; i++) {
    const f = frames[i];
    const stalled = i > 0 && f.t - frames[i - 1].t > maxInterpolation;
    if (stalled) {
      canRecover = false;
    }
    if (f.reason) {
      if (!f.recoverable) canRecover = false;
      if (f.recoverable === false) hardBreak = true;
      continue;
    }
    if (last < 0) start = i;
    else if (f.t - frames[last].t > maxInterpolation || hardBreak) {
      gap = f.t - frames[last].t;
      prior =
        canRecover && gap <= maxBreak ? frames.slice(start, last + 1) : [];
      start = i;
    }
    last = i;
    hardBreak = false;
    canRecover = true;
  }
  // As soon as a full clean suffix exists, stop penalizing earlier
  // interruptions. Select on timestamps and tracking only, never on HR.
  for (let i = last; i > start && start >= 0; i--) {
    if (frames[i - 1].reason || frames[i].t - frames[i - 1].t > 0.1) {
      if (frames[last].t - frames[i].t >= minSeconds) start = i;
      break;
    }
  }
  const current = start < 0 ? [] : frames.slice(start, last + 1);
  const seconds = usableSeconds(current);
  const before = usableSeconds(prior);
  const waiting = last < 0 ? 0 : end - frames[last].t;
  // Only use two separately analyzed sections when each has at least
  // five seconds of support. Never join their waveforms across the break.
  const recovery = seconds < minSeconds && before >= halfWindow;
  const retained = recovery ? halfWindow : 0;
  const interrupted =
    waiting > maxBreak ||
    hardBreak ||
    (waiting > maxInterpolation && !canRecover);
  const credit = interrupted
    ? 0
    : waiting > maxInterpolation
      ? Math.min(halfWindow, seconds)
      : seconds + retained;
  return {
    current,
    prior: recovery ? prior : [],
    recovery,
    seconds,
    previousSeconds: recovery ? before : 0,
    gap,
    progress: Math.min(1, credit / minSeconds),
    needed: Math.max(0, minSeconds - credit),
  };
}

export function summarizeFrames(frames: Frame[]) {
  const issues = new Map<string, number>();
  let maxGap = 0,
    previous = frames[0]?.t ?? 0;
  for (const f of frames) {
    if (f.reason) issues.set(f.reason, 1 + (issues.get(f.reason) ?? 0));
    if (!f.reason) {
      maxGap = Math.max(maxGap, f.t - previous);
      previous = f.t;
    }
  }
  maxGap = Math.max(maxGap, (frames.at(-1)?.t ?? 0) - previous);
  return { maxGap, issues: [...issues].sort((a, b) => b[1] - a[1]) };
}
