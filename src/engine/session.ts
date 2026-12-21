import { defaults, methods, type Options, type Frame } from "./signal";
import type { RollingResult } from "./rolling";
import { ModelRunner } from "./modelRunner";
import { hybridRate, type NeuralReadings } from "./neural";
import { Tracker, loadTracker, type Overlay } from "./tracking";
import { empty, type Point } from "./secondary";
import {
  planWindow,
  summarizeFrames,
  windowSeconds,
  maxInterpolation,
} from "./windows";
import { guidance, lowestFactor } from "./guidance";
export type Reading = RollingResult &
  typeof empty & {
    wave: Point[];
    classical?: number | null;
    hybrid?: number | null;
    models?: NeuralReadings;
  };
function record(
  t: number,
  r: Reading | undefined,
  reason: string,
  options: Options,
  fps: number,
  dropped: number,
  frames: Frame[],
  runner: ModelRunner,
  strict: boolean,
) {
  const summary = summarizeFrames(frames);
  const frame = frames.at(-1);
  return {
    time_s: t,
    hr_bpm: r?.hr ?? null,
    raw_bpm: r?.raw ?? null,
    classical_bpm: r?.classical ?? null,
    hybrid_bpm: r?.hybrid ?? null,
    efficientphys_bpm: r?.models?.EfficientPhys?.hr ?? null,
    tscan_bpm: r?.models?.TSCAN?.hr ?? null,
    networks: runner.names.join(" + "),
    neural_status: runner.status,
    efficientphys_reason: r?.models?.EfficientPhys?.reason ?? "",
    tscan_reason: r?.models?.TSCAN?.reason ?? "",
    require_agreement: strict,
    motion_regression: options.correction !== false,
    low_bpm: options.low,
    high_bpm: options.high,
    ...Object.fromEntries(
      methods.map((m) => [m + "_bpm", r?.comparisons[m] ?? null]),
    ),
    window_checks:
      r?.windows
        .map(
          (w) => w.seconds.toFixed(1) + "s " + (w.hr?.toFixed(1) ?? w.reason),
        )
        .join(" | ") ?? "",
    confirmed_30s: r?.confirmed ?? false,
    off_center: frame?.offCenter ?? null,
    patches_used: r?.patchWeights.flat().filter((w) => w > 0).length ?? 0,
    sqi: r?.sqi ?? null,
    interval_ms: r?.interval ?? null,
    prv_rmssd_ms: r?.rmssd ?? null,
    sdnn_ms: r?.sdnn ?? null,
    rr_br_min: r?.rr ?? null,
    regularity: r?.regularity ?? null,
    mode: options.mode,
    leading: r?.selected || "",
    fps,
    dropped,
    missing: r?.hr == null,
    reason,
    section_s: r?.seconds ?? null,
    recovery: r?.recovery ?? false,
    lowest_factor: lowestFactor(r),
    missing_fraction: r?.missing ?? null,
    longest_gap_s: summary.maxGap,
    frame_issues: summary.issues
      .map(([cause, n]) => cause + " (" + n + ")")
      .join(" | "),
    roi_pixels: frame?.pixels ?? [],
    lighting: frame?.lighting ?? "",
    bvp_t_s: [] as number[],
    bvp_au: [] as number[],
    beat_t_s: [] as number[],
    intervals_ms: [] as number[],
  };
}
export class PulseEngine {
  options: Options = { ...defaults, correction: true };
  runner = new ModelRunner();
  requireAgreement = false;
  captureInputs = false;
  inputs: { generation: number; frame: Frame }[] = [];
  status = "Ready";
  stream?: MediaStream;
  model?: Awaited<ReturnType<typeof loadTracker>>;
  worker?: Worker;
  frames: Frame[] = [];
  rows: ReturnType<typeof record>[] = [];
  current?: Reading;
  overlay?: Overlay;
  tracker?: Tracker;
  get calibration() {
    return planWindow(this.frames);
  }
  get progress() {
    return this.calibration.progress;
  }
  lastInterruption?: { t: number; gap: number; reason: string };
  fps = 0;
  latency = 0;
  dropped = 0;
  elapsed = 0;
  id = 0;
  watch = 0;
  generation = 0;
  guidance = "Allow camera access to begin";
  pending = "";
  since = 0;
  constructor(
    public video: HTMLVideoElement,
    public refresh: () => void,
  ) {}
  getMeasurements() {
    return this.current;
  }
  getSignalQuality() {
    return this.current?.sqi ?? null;
  }
  getGuidance() {
    return this.guidance;
  }
  private async connect(device: string, token: number) {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: {
        deviceId: device ? { exact: device } : undefined,
        width: { ideal: 1280 },
        height: { ideal: 720 },
        frameRate: { ideal: 30, max: 60 },
      },
    });
    if (token !== this.generation) {
      stream.getTracks().forEach((t) => t.stop());
      return;
    }
    this.stream = stream;
    const track = stream.getVideoTracks()[0];
    const caps = track.getCapabilities?.() as any;
    for (const key of ["exposureMode", "whiteBalanceMode"])
      if (caps?.[key]?.includes("continuous"))
        await track
          .applyConstraints({ advanced: [{ [key]: "continuous" }] })
          .catch(() => {});
    if (token !== this.generation) return;
    this.video.srcObject = stream;
    await this.video.play();
    const model = await loadTracker();
    if (token !== this.generation) {
      model.close();
      return;
    }
    this.model = model;
  }
  async initialize() {
    if (!navigator.mediaDevices?.getUserMedia)
      throw Error("Camera requires HTTPS or localhost");
  }
  async start(device = "") {
    this.stop();
    const token = this.generation;
    this.status = "Connecting";
    this.guidance = "Starting the camera and face tracker…";
    this.refresh();
    try {
      await this.initialize();
      await this.connect(device, token);
      if (token !== this.generation) return;
      this.tracker = new Tracker();
      void this.runner.start();
      this.status = "Live";
      this.guidance = "Center your face in the guide";
      this.worker = new Worker(
        new URL("../workers/analyze.ts", import.meta.url),
        { type: "module" },
      );
      this.worker.onerror = () =>
        this.stop("Error", "Signal processing failed. Retry measurement.");
      let last = performance.now(),
        lastRun = 0,
        lastUI = 0,
        lastMedia = -1,
        presented = 0,
        busy = false,
        started = last,
        offset = this.elapsed,
        invalid = -1,
        lastValid = -1,
        interruption = "";
      const recent: number[] = [];
      this.worker.onmessage = ({ data: r }: { data: Reading }) => {
        busy = false;
        if (token !== this.generation) return;
        if (r.time <= invalid || this.elapsed - r.time > 1.4) {
          this.append(r.time, "Interrupted or outdated window");
          return;
        }
        r.classical = r.hr;
        r.models = Object.fromEntries(
          Object.entries(this.runner.results).filter(
            ([, v]) => Math.abs(r.time - v.time) <= 0.85,
          ),
        );
        r.hybrid = hybridRate(r.hr, r.time, this.runner.names, r.models!);
        if (this.requireAgreement && r.hr && !r.hybrid) {
          r.reason = this.runner.status.startsWith("Model unavailable")
            ? "Model unavailable · check Settings"
            : this.runner.status.startsWith("Inference too slow")
              ? "Model too slow · select just one in Settings"
              : "Waiting for neural agreement";
          r.hr = null;
          r.wave = [];
          r.trace = [];
          Object.assign(r, empty);
          this.worker?.postMessage({ clear: true });
        }
        this.current = r;
        this.append(r.time, r.reason, r);
        this.refresh();
      };
      this.watch = window.setInterval(() => {
        if (performance.now() - last > 650) {
          this.elapsed = offset + (performance.now() - started) / 1000;
          invalid = this.elapsed;
          this.current = undefined;
          this.overlay = undefined;
          this.fps = 0;
          this.frames = [];
          this.runner.clear();
          interruption = "Camera stalled";
          this.guidance = "Camera stalled. Check the connection.";
          if (this.elapsed - (this.rows.at(-1)?.time_s ?? 0) >= 1)
            this.append(this.elapsed, "Camera stalled");
          this.refresh();
        }
        if (this.current && this.elapsed - this.current.time > 1.6) {
          this.current = undefined;
          this.refresh();
        }
      }, 250);
      const next = (_: number, m?: VideoFrameCallbackMetadata) => {
        if (token !== this.generation) return;
        try {
          this.id = this.video.requestVideoFrameCallback
            ? this.video.requestVideoFrameCallback(next)
            : requestAnimationFrame(next);
          const media = m?.mediaTime ?? this.video.currentTime;
          if (media <= lastMedia) return;
          lastMedia = media;
          const now = performance.now();
          last = now;
          if (m && presented)
            this.dropped += Math.max(0, m.presentedFrames - presented - 1);
          presented = m?.presentedFrames ?? 0;
          const t =
            offset +
            ((m?.captureTime ?? m?.presentationTime ?? now) - started) / 1000;
          if (t <= this.elapsed) return;
          this.elapsed = t;
          recent.push(t);
          while (t - recent[0] > 2) recent.shift();
          this.fps = (recent.length - 1) / (t - recent[0] || 1);
          const { frame, overlay } = this.tracker!.sample(
            this.video,
            this.model!,
            t,
          );
          this.overlay = overlay;
          if (recent.length > 6 && t - recent[0] > 1 && this.fps < 15) {
            frame.reason = "Close other camera apps";
            frame.recoverable = undefined;
          }
          if (frame.reason) {
            this.runner.clear();
            interruption = frame.reason;
            invalid = t;
            this.current = undefined;
            if (
              this.guidance.startsWith("Signal detected") ||
              this.guidance.startsWith("Pulse confirmed")
            )
              this.guidance = "Checking camera conditions…";
          } else {
            if (this.runner.names.length) {
              try {
                this.runner.sample(this.tracker!, overlay, t, this.options);
              } catch {
                this.runner.stop();
                this.runner.status = "Model unavailable · capture failed";
              }
            }
            if (lastValid >= 0 && t - lastValid > maxInterpolation) {
              this.lastInterruption = {
                t,
                gap: t - lastValid,
                reason: interruption || "Camera frame gap",
              };
              this.current = undefined;
              invalid = t - 1e-6;
              this.worker!.postMessage({ clear: true });
              this.guidance = "Signal interrupted · Checking new frames";
            }
            lastValid = t;
            interruption = "";
          }
          this.frames.push(frame);
          // Explicitly opt in to numeric research data. Never retain images,
          // neural crops or full facial landmark arrays in this log.
          if (this.captureInputs && this.inputs.length < 36000)
            this.inputs.push({ generation: token, frame });
          while (t - this.frames[0].t > windowSeconds) this.frames.shift();
          if (t - lastRun >= 0.99 && !busy) {
            lastRun = t;
            if (frame.reason) {
              this.append(t, frame.reason);
              this.worker!.postMessage({ clear: true });
            } else {
              busy = true;
              this.worker!.postMessage({
                frames: this.frames,
                options: this.options,
              });
            }
          }
          const message = guidance(frame, this.current);
          if (this.pending !== message) {
            this.pending = message;
            this.since = t;
          }
          if (t - this.since > (frame.reason ? 0.22 : 0.5))
            this.guidance = message;
          this.latency = performance.now() - now;
          if (now - lastUI > 90) {
            lastUI = now;
            this.refresh();
          }
        } catch (e) {
          console.error(e);
          this.stop("Error", "Tracking failed. Retry measurement.");
        }
      };
      this.stream!.getVideoTracks()[0].onended = () =>
        this.stop("Error", "Camera disconnected. Reconnect and retry.");
      next(last);
    } catch (e) {
      if (token !== this.generation) return;
      console.error(e);
      this.stop(
        "Error",
        e instanceof DOMException && e.name === "NotAllowedError"
          ? "Allow camera access in your browser, then retry."
          : this.stream
            ? "Unable to start face tracking. Check WebGL and retry."
            : "Camera unavailable. Check permissions and close other camera apps.",
      );
    }
  }
  append(t: number, reason: string, r?: Reading) {
    const prev = this.rows.at(-1);
    if (prev && t <= prev.time_s) return;
    const row = record(
      t,
      r,
      reason,
      this.options,
      this.fps,
      this.dropped,
      this.frames.filter((f) => f.t <= t),
      this.runner,
      this.requireAgreement,
    );
    for (const p of r?.wave ?? [])
      if (p.t > (prev?.bvp_t_s.at(-1) ?? prev?.time_s ?? 0)) {
        row.bvp_t_s.push(p.t);
        row.bvp_au.push(p.v);
      }
    for (const b of r?.beats ?? [])
      if (b.t > (prev?.beat_t_s.at(-1) ?? prev?.time_s ?? 0)) {
        row.beat_t_s.push(b.t);
        row.intervals_ms.push(b.ms);
      }
    this.rows.push(row);
  }
  stop(
    status = "Stopped",
    message = "Camera off · Session retained in memory",
  ) {
    this.generation++;
    clearInterval(this.watch);
    if (this.video.cancelVideoFrameCallback)
      this.video.cancelVideoFrameCallback(this.id);
    else cancelAnimationFrame(this.id);
    this.stream?.getTracks().forEach((t) => t.stop());
    this.video.srcObject = null;
    this.stream = undefined;
    this.worker?.terminate();
    this.worker = undefined;
    this.runner.stop();
    this.model?.close();
    this.model = undefined;
    this.frames = [];
    this.lastInterruption = undefined;
    this.tracker = undefined;
    this.current = undefined;
    this.overlay = undefined;
    this.status = status;
    this.guidance = message;
    this.fps = 0;
    this.pending = "";
    this.refresh();
  }
  pause() {
    this.stop("Paused", "Measurement paused · Camera off");
  }
  resume(device = "") {
    return this.start(device);
  }
  reset() {
    this.rows = [];
    this.inputs = [];
    this.captureInputs = false;
    this.elapsed = this.dropped = 0;
    this.stop("Ready", "Allow camera access to begin");
  }
  exportData(format: string) {
    if (format === "Replay")
      return JSON.stringify({
        version: 2,
        inputs: this.inputs,
        updates: this.rows.map((r) => r.time_s),
        settings: this.rows.map((r) => ({
          low: r.low_bpm,
          high: r.high_bpm,
          mode: r.mode,
          correction: r.motion_regression,
        })),
      });
    if (format === "JSON") return JSON.stringify(this.rows, null, 2);
    const cell = (v: unknown) =>
      '"' +
      (Array.isArray(v) ? v.join(" ") : String(v ?? "")).replaceAll('"', '""') +
      '"';
    return [
      Object.keys(this.rows[0]).join(","),
      ...this.rows.map((r) => Object.values(r).map(cell).join(",")),
    ].join("\n");
  }
}
