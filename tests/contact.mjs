// Public contact PPG only. Never used by the browser application.
import { readFileSync } from "node:fs";
import { estimatePulse, interpolate, mean } from "../src/engine/signal.ts";
import { validate } from "../src/validation.ts";
const all = [],
  ref = ["time_s,hr_bpm"];
for (let n = 1; n <= 5; n++) {
  function column(file, name) {
    const [header, ...lines] = readFileSync(
      ".qa/bidmc_0" + n + "_" + file + ".csv",
      "utf8",
    )
      .trim()
      .split(/\r?\n/);
    const i = header
      .split(",")
      .map((v) => v.trim())
      .indexOf(name);
    if (i < 0) throw Error(name);
    return lines.map((line) => Number(line.split(",")[i]));
  }
  const signal = column("Signals", "PLETH"),
    hr = column("Numerics", "HR");
  const ts = signal.map((_, i) => i / 125);
  let valid = 0;
  for (let s = 0; s < 468; s += 12) {
    const x = interpolate(
      ts,
      signal,
      Array.from({ length: 360 }, (_, i) => s + i / 30),
    );
    const m = mean(x),
      reference = mean(hr.slice(s, s + 12));
    if (!Number.isFinite(reference) || reference <= 0) continue;
    const p = estimatePulse(x.map((v) => (v - m) * 0.01));
    const t = n * 500 + s;
    ref.push(t + "," + reference);
    const accept = !p.reason && p.score >= 0.55;
    if (accept) valid++;
    all.push({ time_s: t, hr_bpm: accept ? p.bpm : null });
  }
  console.log(n, valid);
}
const {
  "Acquisition (s)": unused,
  "Mean recovery (s)": gap,
  ...metrics
} = validate(all, ref.join("\n"));
console.log(metrics);
