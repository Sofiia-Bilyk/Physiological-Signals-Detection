// Subpixel elliptical masks in the coordinate system of the sampled frame.
export type Patch = {
  x: number;
  y: number;
  rx: number;
  ry: number;
  cos: number;
  sin: number;
};
type Point = { x: number; y: number };

export function facialPatches(
  p: Point[],
  w: number,
  h: number,
  previous?: Patch[],
  dt = 1,
) {
  const dx = (p[454].x - p[234].x) * w,
    dy = (p[454].y - p[234].y) * h;
  const width = Math.hypot(dx, dy) || 1,
    cos = dx / width,
    sin = dy / width;
  return [
    [10, 9],
    [280, 330],
    [50, 101],
  ].map(([a, b], i) => {
    const down = i === 0 ? 0 : 0.055;
    // Offset along the face axis to avoid the lower edges of eyeglasses.
    const x = ((p[a].x + p[b].x) * w) / 2 - dy * down;
    const y = ((p[a].y + p[b].y) * h) / 2 + dx * down;
    const lateral = Math.abs((x - p[1].x * w) * cos + (y - p[1].y * h) * sin);
    const rx = i === 0 ? 0.19 * width : Math.min(0.105 * width, 0.45 * lateral);
    const ry =
      i === 0
        ? Math.min(
            0.068 * width,
            0.38 * Math.hypot((p[a].x - p[b].x) * w, (p[a].y - p[b].y) * h),
          )
        : 0.072 * width;
    const last = previous?.[i];
    // Smooth only small landmark jitter. Follow genuine displacement immediately.
    if (
      !last ||
      Math.hypot(last.x - x, last.y - y) > 0.018 * width ||
      dt > 0.15
    )
      return { x, y, rx, ry, cos, sin };
    const k = 1 - Math.exp(-dt / 0.08);
    return {
      x: last.x + k * (x - last.x),
      y: last.y + k * (y - last.y),
      rx: last.rx + k * (rx - last.rx),
      ry: last.ry + k * (ry - last.ry),
      cos,
      sin,
    };
  });
}

export function outline(p: Patch, w: number, h: number) {
  return Array.from({ length: 32 }, (_, i) => {
    const u = p.rx * Math.cos((i * Math.PI) / 16),
      v = p.ry * Math.sin((i * Math.PI) / 16);
    return [
      (p.x + u * p.cos - v * p.sin) / w,
      (p.y + u * p.sin + v * p.cos) / h,
    ];
  });
}

// Median luminance is local to each patch. Spatial tapering avoids hard
// color jumps when landmark jitter moves a boundary over a high-contrast edge.
export function samplePatch(data: Uint8ClampedArray, size: number, p: Patch) {
  const histogram = new Uint32Array(256);
  let total = 0,
    light = 0;
  const weights = new Float32Array(size * size);
  for (let row = 0; row < size; row++) {
    const y = row + 0.5 - p.y;
    for (let col = 0; col < size; col++) {
      const x = col + 0.5 - p.x;
      const d =
        ((x * p.cos + y * p.sin) / p.rx) ** 2 +
        ((y * p.cos - x * p.sin) / p.ry) ** 2;
      if (!(d < 1)) continue;
      const j = row * size + col,
        k = 4 * j,
        r = data[k],
        g = data[k + 1],
        b = data[k + 2];
      const l = 0.299 * r + 0.587 * g + 0.114 * b;
      total++;
      light += l;
      histogram[Math.round(l)]++;
      if (l >= 32 && Math.max(r, g, b) <= 249 && b <= 1.25 * r && g <= 1.2 * r)
        weights[j] = Math.min(1, 4 * (1 - d));
    }
  }
  let median = 0,
    n = histogram[0];
  while (n < total / 2) n += histogram[++median];
  let count = 0,
    weight = 0,
    r = 0,
    g = 0,
    b = 0;
  const tolerance = Math.max(14, median * 0.24);
  for (let j = 0; j < weights.length; j++) {
    if (!weights[j]) continue;
    const k = j * 4;
    const l = 0.299 * data[k] + 0.587 * data[k + 1] + 0.114 * data[k + 2];
    const w =
      weights[j] * Math.max(0, 1 - ((l - median) / tolerance) ** 2) ** 2;
    if (!w) continue;
    count++;
    weight += w;
    r += w * data[k];
    g += w * data[k + 1];
    b += w * data[k + 2];
  }
  const rgb =
    count > 80 && count > 0.6 * total && weight > 0
      ? [r / weight, g / weight, b / weight]
      : null;
  return { rgb, count, light: light / (total || 1) };
}

export function checkLighting(lights: number[], background: number) {
  const visible = lights.filter((l) => l > 0);
  const light =
    visible.reduce((s, x) => s + x, 0) / Math.max(visible.length, 1);
  const backlit = background > 190 && background > 1.55 * light;
  const reason =
    backlit && light < 95
      ? "Move away from the bright background"
      : light < 52
        ? "Increase light on your face"
        : light > 222
          ? "Reduce the light on your face"
          : lights[1] &&
              lights[2] &&
              Math.abs(lights[1] - lights[2]) > light * 0.4
            ? "Face the light source directly"
            : "";
  return {
    light,
    reason,
    lighting: backlit
      ? "Backlit"
      : reason
        ? "Adjust"
        : lights.some((l) => !l)
          ? "Check"
          : "Even",
  };
}

export function motionSpeed(p: Point[], last: Point[], delta: number) {
  // Median displacement over geometrically distributed anchors. One flickering
  // nose landmark should not reject the entire frame.
  const speeds = [1, 6, 10, 33, 263, 234, 454].map(
    (i) => Math.hypot(p[i].x - last[i].x, p[i].y - last[i].y) / delta,
  );
  return speeds.sort((a, b) => a - b)[3];
}
