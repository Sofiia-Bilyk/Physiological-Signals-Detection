import { estimatePulse, interpolate, type Options } from "./signal.ts";
export const networks = ["EfficientPhys", "TSCAN"] as const;
export type Network = (typeof networks)[number];
export type NeuralPoint = { t: number; v: number };
export type NeuralReading = {
  hr: number | null;
  time: number;
  reason: string;
  latency: number;
};
export type NeuralReadings = Partial<Record<Network, NeuralReading>>;
export const plane = 72 * 72;
export const stride = 3 * plane;
export function prepareClip(images: Uint8Array[], name: Network) {
  if (images.length !== 11 || images.some((a) => a.length !== stride))
    throw Error("Expected 11 RGB crops at 72 × 72");
  const dual = name === "TSCAN",
    length = dual ? 10 : 11;
  const values = new Float32Array(length * stride * (dual ? 2 : 1));
  let total = 0,
    square = 0,
    dTotal = 0,
    dSquare = 0;
  for (let i = 0; i < length; i++) {
    const base = i * (dual ? 2 : 1) * stride;
    for (let j = 0; j < stride; j++) {
      const x = images[i][j],
        channel = (j % 3) * plane + Math.floor(j / 3);
      values[base + channel + (dual ? stride : 0)] = x;
      total += x;
      square += x * x;
      if (dual) {
        const y = images[i + 1][j],
          d = (y - x) / (x + y + 1e-7);
        values[base + channel] = d;
        dTotal += d;
        dSquare += d * d;
      }
    }
  }
  const n = length * stride,
    m = total / n,
    std = Math.sqrt(Math.max(0, square / n - m * m)) || 1;
  const ds = Math.sqrt(Math.max(0, dSquare / n - (dTotal / n) ** 2)) || 1;
  for (let k = 0; k < values.length; k++) {
    values[k] =
      dual && Math.floor(k / stride) % 2 === 0
        ? values[k] / ds
        : (values[k] - m) / std;
  }
  return values;
}
export function neuralRate(points: NeuralPoint[], options: Options) {
  const end = points.at(-1)?.t ?? 0,
    data = points.filter((p) => end - p.t <= 18);
  const span = data.length ? end - data[0].t : 0;
  const fail = (reason: string) => ({ hr: null, reason, time: end });
  if (span < 10) return fail("Collecting model output");
  if (
    data.length / span < 26 ||
    data.length / span > 34 ||
    data.some(
      (p, i) => !Number.isFinite(p.v) || (i && p.t - data[i - 1].t > 0.12),
    )
  )
    return fail("Model needs steady 30 fps");
  // Both checkpoints predict pulse differences. Integrate after removing
  // the mean derivative and apply the same timestamp and spectral checks.
  const mean = data.reduce((s, p) => s + p.v, 0) / data.length;
  let sum = 0;
  const trace = interpolate(
    data.map((p) => p.t),
    data.map((p) => (sum += p.v - mean)),
    Array.from({ length: Math.floor(span * 30) }, (_, i) => data[0].t + i / 30),
  );
  const pulse = estimatePulse(trace, options, [], true);
  if (pulse.reason || pulse.score < 0.55)
    return fail(pulse.reason || "Weak model signal");
  return { hr: pulse.bpm, time: end, reason: "" };
}
export function hybridRate(
  classical: number | null,
  at: number,
  models: Network[],
  results: NeuralReadings,
) {
  if (!models.length || !classical) return null;
  for (const name of models) {
    const reading = results[name];
    if (
      !reading?.hr ||
      Math.abs(at - reading.time) > 0.85 ||
      Math.abs(classical - reading.hr) > 5
    )
      return null;
  }
  return classical;
}
