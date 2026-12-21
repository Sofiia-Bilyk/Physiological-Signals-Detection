import { mean, methods } from "./engine/signal.ts";
export type Row = { time_s: number; hr_bpm: number | null; reason: string };
export function coverage(rows: Row[]) {
  const first = rows.find((r) => r.hr_bpm != null);
  let lost: number | undefined;
  const recoveries: number[] = [];
  let streak = 0,
    longest = 0;
  for (const r of rows) {
    streak = r.hr_bpm == null ? 0 : streak + 1;
    longest = Math.max(streak, longest);
    if (!first || r.time_s <= first.time_s) continue;
    if (r.hr_bpm == null) lost ??= r.time_s;
    else if (lost != null) {
      recoveries.push(r.time_s - lost);
      lost = undefined;
    }
  }
  return {
    "Elapsed (s)": rows.at(-1)?.time_s ?? 0,
    "Longest run (updates)": longest,
    "Valid %": rows.length
      ? (100 * rows.filter((r) => r.hr_bpm != null).length) / rows.length
      : null,
    "Acquisition (s)": first?.time_s ?? null,
    "Mean recovery (s)": recoveries.length ? mean(recoveries) : null,
  };
}
export function compareMethods(rows: Row[], csv: string, offset = 0) {
  if (!Number.isFinite(offset))
    throw Error("Enter the sensor offset in seconds");
  const keys = ["classical", ...methods, "efficientphys", "tscan", "hybrid"];
  const byKey = (key: string) =>
    rows.map((row) => {
      const v = (row as Record<string, unknown>)[key + "_bpm"];
      return {
        ...row,
        hr_bpm: typeof v === "number" && Number.isFinite(v) ? v : null,
      };
    });
  const primary = byKey("classical");
  function score(series: Row[]) {
    try {
      return validate(series, csv, offset);
    } catch (e) {
      if (e instanceof Error && e.message.startsWith("No accepted"))
        return null;
      throw e;
    }
  }
  const comparisons = keys.map((name) => {
    const series = byKey(name);
    const joint = series.map(
      (v, i) => v.hr_bpm != null && primary[i].hr_bpm != null,
    );
    const paired = score(series.filter((_, i) => joint[i]));
    const baseline = score(primary.filter((_, i) => joint[i]));
    return {
      name,
      coverage: coverage(series)["Valid %"],
      matched: paired?.Matched ?? 0,
      mae: paired?.MAE ?? null,
      baseline: baseline?.MAE ?? null,
      all: score(series),
    };
  });
  return { main: score(rows), comparisons };
}
export function validate(rows: Row[], csv: string, offset = 0) {
  const [head, ...lines] = csv.trim().split(/\r?\n/);
  if (head.trim() !== "time_s,hr_bpm" || !lines.length)
    throw Error("Expected time_s,hr_bpm and numeric rows");
  let last = -1;
  const ref = lines.map((l) => {
    const v = l.split(",");
    const [t, h] = v.map(Number);
    if (
      v.length !== 2 ||
      !v[0].trim() ||
      !Number.isFinite(t + h) ||
      t < 0 ||
      t <= last ||
      h <= 0
    )
      throw Error("Check increasing seconds and positive bpm");
    last = t;
    return { t, h };
  });
  const x: number[] = [],
    y: number[] = [];
  let j = 0;
  for (const r of rows) {
    if (r.hr_bpm == null || j === ref.length) continue;
    const sensorTime = r.time_s + offset;
    while (
      j + 1 < ref.length &&
      Math.abs(ref[j + 1].t - sensorTime) < Math.abs(ref[j].t - sensorTime)
    )
      j++;
    if (Math.abs(ref[j].t - sensorTime) <= 0.5) {
      x.push(r.hr_bpm);
      y.push(ref[j++].h);
    }
  }
  if (!x.length) throw Error("No accepted timestamps within 0.5 s");
  const d = x.map((v, i) => v - y[i]),
    bias = mean(d);
  const sum = (a: number[]) => mean(a) * a.length;
  const ss = (a: number[]) => {
    const m = mean(a);
    return sum(a.map((v) => (v - m) ** 2));
  };
  const spread = 1.96 * Math.sqrt(ss(d) / (d.length - 1));
  const mx = mean(x),
    my = mean(y),
    den = Math.sqrt(ss(x) * ss(y));
  return {
    ...coverage(rows),
    Matched: x.length,
    MAE: mean(d.map(Math.abs)),
    RMSE: Math.sqrt(mean(d.map((v) => v * v))),
    Bias: bias,
    "Pearson r": den
      ? sum(x.map((v, i) => (v - mx) * (y[i] - my))) / den
      : null,
    "Lower LoA": x.length > 1 ? bias - spread : null,
    "Upper LoA": x.length > 1 ? bias + spread : null,
  };
}
