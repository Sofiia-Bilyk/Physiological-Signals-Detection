import { analyze, type Frame, type Options } from "../engine/signal";
import { secondary, type Point } from "../engine/secondary";
let points: Point[] = [],
  prev: number | undefined;
self.onmessage = ({
  data,
}: {
  data: { frames: Frame[]; options: Options; clear?: boolean };
}) => {
  if (data.clear) {
    points = [];
    prev = undefined;
    return;
  }
  const r = analyze(data.frames, data.options, prev);
  prev = r.hr ?? undefined;
  const continuous =
    r.hr != null &&
    !r.recovery &&
    r.trace.length >= 30 &&
    (r.sqi ?? 0) >= 75 &&
    r.fps >= 24 &&
    r.missing <= 0.025;
  if (!continuous) points = [];
  const wave = r.trace.map((v, i) => ({ v, t: r.start + i / 30 }));
  const last = points.at(-1);
  if (continuous) {
    if (last && (wave.at(-1)!.t - last.t > 1.6 || wave[0].t > last.t))
      points = [];
    if (points.length) {
      const overlap = wave
        .filter((p) => p.t <= last!.t)
        .slice(-Math.min(60, points.length));
      if (
        overlap.reduce(
          (s, p, i) => s + p.v * points[points.length - overlap.length + i].v,
          0,
        ) < 0
      ) {
        wave.forEach((p) => (p.v *= -1));
        r.trace = wave.map((p) => p.v);
      }
    }
    points = points
      .concat(wave.filter((p) => !points.length || p.t > last!.t + 0.016))
      .filter((p) => r.time - p.t < 65);
  }
  self.postMessage({ ...r, ...secondary(points, r), wave });
};
