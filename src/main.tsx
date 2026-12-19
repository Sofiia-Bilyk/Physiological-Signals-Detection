import { useEffect, useState, useRef, useReducer } from "react";
import { createRoot } from "react-dom/client";
import {
  Activity,
  HeartPulse,
  Wind,
  AudioLines,
  ChartNoAxesColumn,
  Settings2,
  Video,
  ScanFace,
  Sun,
  Move,
  Monitor,
  Play,
  Pause,
  Square,
  RotateCcw,
  Download,
  ShieldCheck,
  Terminal,
  FlaskConical,
  X,
  Info,
  ChevronDown,
  Timer,
  CameraOff,
  Focus,
} from "lucide-react";
import { PulseEngine } from "./engine/session";
import { summarizeFrames } from "./engine/windows";
import { validate, coverage } from "./validation";
import "./style.css";

const names = ["Forehead", "Left cheek", "Right cheek"];
const fmt = (v?: number | null, d = 0) => (v == null ? "—" : v.toFixed(d));
const clock = (s: number) =>
  [Math.floor(s / 60), Math.floor(s % 60)]
    .map((x) => String(x).padStart(2, "0"))
    .join(":");
function Chart({
  data,
  color = "#098b80",
  min,
  max,
  label,
}: {
  data: (number | null)[];
  color?: string;
  min?: number;
  max?: number;
  label: string;
}) {
  const values = data.filter((x): x is number => x != null);
  const lo = min ?? Math.min(...values),
    hi = max ?? Math.max(...values);
  return (
    <div className="chart" role="img" aria-label={label}>
      {values.length > 1 ? (
        <svg viewBox="0 0 600 100" preserveAspectRatio="none">
          <path
            d={data
              .map((v, i) =>
                v == null
                  ? ""
                  : (data[i - 1] == null ? "M" : "L") +
                    (600 * i) / (data.length - 1) +
                    " " +
                    (hi === lo ? 50 : 93 - (86 * (v - lo)) / (hi - lo)),
              )
              .join(" ")}
            fill="none"
            stroke={color}
            strokeWidth="2"
            vectorEffect="non-scaling-stroke"
          />
        </svg>
      ) : (
        <span>{label}</span>
      )}
    </div>
  );
}
function Guide() {
  return (
    <svg className="guide" viewBox="0 0 260 286" aria-hidden>
      <path
        fill="none"
        stroke="#81d7cb"
        strokeWidth="2"
        strokeLinecap="round"
        d="M12 46V25Q12 15 22 15H44 M216 15H238Q248 15 248 25V46 M12 240V261Q12 271 22 271H44 M216 271H238Q248 271 248 261V240"
      />
      {Array.from({ length: 44 }, (_, j) => {
        const v = (j - 21.5) / 22,
          y = 142 + v * 118,
          w = 88 * Math.sqrt(1 - v * v) * (1 - 0.21 * Math.max(0, v));
        return Array.from({ length: 33 }, (_, i) => {
          const u = (i - 16) / 16,
            x = u * w,
            z = Math.sqrt(1 - u * u),
            nose = Math.exp(-u * u * 44 - (v - 0.13) ** 2 * 18),
            eyes = Math.exp(
              -((Math.abs(u) - 0.43) ** 2 * 42 + (v + 0.12) ** 2 * 190),
            ),
            mouth = Math.exp(-u * u * 8 - (v - 0.47) ** 2 * 280);
          return (
            <circle
              key={i}
              cx={130 + x}
              cy={y + (6 * v + 4) * z + 11 * nose - 5 * eyes + 3 * mouth}
              r={0.85 + 0.44 * z}
              fill="#93e3d7"
              opacity={
                (0.36 + 0.44 * z - 0.32 * eyes - 0.22 * mouth) *
                (0.9 - 0.24 * v)
              }
            />
          );
        });
      })}
    </svg>
  );
}
function App() {
  const video = useRef<HTMLVideoElement>(null),
    engine = useRef<PulseEngine | null>(null);
  const [, render] = useReducer((n) => n + 1, 0);
  const [panel, open] = useState(""),
    [devices, update] = useState<MediaDeviceInfo[]>([]),
    [device, setDevice] = useState(""),
    [mesh, setMesh] = useState(false),
    [roi, setRoi] = useState(true),
    [resp, setResp] = useState(false),
    [report, setReport] = useState<ReturnType<typeof validate> | string>("");
  async function cameras() {
    try {
      update(
        (await navigator.mediaDevices.enumerateDevices()).filter(
          (x) => x.kind === "videoinput",
        ),
      );
    } catch {}
  }
  useEffect(() => {
    const e = (engine.current = new PulseEngine(video.current!, render));
    const off = () => e.stop();
    window.addEventListener("pagehide", off);
    navigator.mediaDevices?.addEventListener("devicechange", cameras);
    cameras();
    render();
    return () => {
      off();
      window.removeEventListener("pagehide", off);
      navigator.mediaDevices?.removeEventListener("devicechange", cameras);
    };
  }, []);
  const e = engine.current,
    r = e?.current,
    rows = e?.rows ?? [],
    frame = e?.frames.at(-1),
    o = e?.overlay;
  const live = e?.status === "Live",
    busy = e?.status === "Connecting",
    paused = e?.status === "Paused",
    ready = !!r?.hr;
  const calibration = e?.calibration;
  const interruption = e?.lastInterruption;
  const summary = panel === "Research" && e ? summarizeFrames(e.frames) : null;
  const rejected = new Map<string, number>();
  if (summary)
    for (const row of rows) {
      if (row.missing && !row.reason.startsWith("Collecting"))
        rejected.set(row.reason, (rejected.get(row.reason) ?? 0) + 1);
    }
  const issue = frame?.reason || "",
    sqi = r?.sqi,
    quality =
      sqi == null
        ? live && frame && !issue && (calibration?.needed ?? 0) > 0
          ? "Collecting"
          : "No signal"
        : !ready
          ? "Weak"
          : sqi >= 75
            ? "Good"
            : "Moderate";
  const history = rows.slice(-60);
  const candidate =
    r?.list.find((c) => c.mode === r.selected && c.roi === r.selectedRoi) ??
    r?.list[0];
  async function begin(id = device) {
    open("");
    setReport("");
    await e?.start(id);
    cameras();
  }
  function reset() {
    e?.reset();
    setReport("");
    open("");
  }
  function download(format: string) {
    if (!e || !rows.length) return;
    const a = document.createElement("a");
    a.href = URL.createObjectURL(
      new Blob([e.exportData(format)], {
        type: format === "CSV" ? "text/csv" : "application/json",
      }),
    );
    a.download = "PulseLab-" + Date.now() + "." + format.toLowerCase();
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    open("");
  }
  const metrics = [
    {
      title: "Heart rate",
      unit: "bpm",
      icon: HeartPulse,
      value: r?.hr,
      key: "hr_bpm",
      color: "coral",
    },
    {
      title: "Respiration",
      unit: "br/min",
      icon: Wind,
      value: r?.rr,
      key: "rr_br_min",
      color: "blue",
    },
    {
      title: "Pulse variability",
      unit: "ms",
      icon: Activity,
      value: r?.rmssd,
      key: "prv_rmssd_ms",
      color: "purple",
    },
    {
      title: "Signal quality",
      unit: "/ 100",
      icon: ChartNoAxesColumn,
      value: sqi,
      key: "sqi",
      color: "teal",
    },
  ] as const;
  const checks = [
    {
      icon: ScanFace,
      name: "Face",
      value: o?.points.length ? "Detected" : "Searching",
      ok: !!o?.points.length,
    },
    {
      icon: Sun,
      name: "Lighting",
      value: frame?.lighting ?? "Check",
      ok: frame?.lighting === "Even",
    },
    {
      icon: Move,
      name: "Motion",
      value: (frame?.motion ?? 0) > 0.16 ? "High" : "Stable",
      ok: (frame?.motion ?? 0) <= 0.16,
    },
    {
      icon: Monitor,
      name: "Frame rate",
      value: fmt(e?.fps) + " fps",
      ok: (e?.fps ?? 0) >= 15,
    },
  ];
  return (
    <>
      <header>
        <div className="wrap flex items-center justify-between">
          <div className="brand">
            <b>
              <Activity size={25} />
            </b>
            PulseLab
          </div>
          <nav>
            <span className="status">
              <i
                className={live ? "good" : e?.status === "Error" ? "bad" : ""}
              />
              {live
                ? "Camera connected"
                : busy
                  ? "Connecting"
                  : e?.status === "Error"
                    ? "Camera error"
                    : "Camera off"}
            </span>
            <button
              aria-label="Developer"
              disabled={busy}
              onClick={() => open("Research")}
            >
              <Terminal /> <span>Developer</span>
            </button>
            <button
              aria-label="Settings"
              disabled={busy}
              onClick={() => open("Settings")}
            >
              <Settings2 />
            </button>
          </nav>
        </div>
      </header>
      <main className="wrap">
        <div className="heading">
          <h1>Measurement workspace</h1>
          <button className="link" onClick={() => open("Validation")}>
            <FlaskConical />
            Reference validation
          </button>
        </div>
        <section className="workspace">
          <article className="capture">
            <div className="row">
              <h2>
                <Video />
                Live camera
              </h2>
              <button
                disabled={busy}
                className="sub"
                onClick={() => open("Settings")}
              >
                <Focus />
                {roi ? "Regions on" : "Regions off"}
                <ChevronDown />
              </button>
            </div>
            <div className="preview">
              <video
                ref={video}
                muted
                playsInline
                className={live ? "show" : ""}
              />
              {live && o?.points.length ? (
                <svg
                  className="mirror"
                  viewBox="0 0 1 1"
                  preserveAspectRatio="none"
                  style={{
                    width:
                      video.current!.clientWidth / video.current!.clientHeight >
                      video.current!.videoWidth / video.current!.videoHeight
                        ? (video.current!.clientHeight *
                            video.current!.videoWidth) /
                          video.current!.videoHeight
                        : "100%",
                    height:
                      video.current!.clientWidth / video.current!.clientHeight >
                      video.current!.videoWidth / video.current!.videoHeight
                        ? "100%"
                        : (video.current!.clientWidth *
                            video.current!.videoHeight) /
                          video.current!.videoWidth,
                  }}
                >
                  {mesh &&
                    o.points.map((p, i) => (
                      <circle
                        key={i}
                        cx={p.x}
                        cy={p.y}
                        r=".0018"
                        fill="white"
                      />
                    ))}
                  {roi &&
                    o.polys.map((p, i) => (
                      <polygon
                        key={i}
                        points={p.join(" ")}
                        fill={frame?.z[i] ? "#4ee5c344" : "#ed963544"}
                        stroke={frame?.z[i] ? "#72ffdb" : "#ffb256"}
                        strokeWidth=".002"
                      />
                    ))}
                </svg>
              ) : (
                <Guide />
              )}
              <div className="tag">
                <i className={live ? "good" : ""} />
                {live
                  ? "Live"
                  : busy
                    ? "Connecting"
                    : paused
                      ? "Paused"
                      : "Standby"}
              </div>
              <span className="fps">{live ? fmt(e?.fps) : "—"} FPS</span>
              {!live && (
                <div className="hint">
                  {busy
                    ? "Initializing camera…"
                    : "Position your face inside the guide"}
                </div>
              )}
            </div>
            <div
              className={
                "notice " +
                (issue ||
                (!ready &&
                  (frame?.lighting === "Backlit" ||
                    (r?.reason && !r.reason.startsWith("Collecting"))))
                  ? "warn"
                  : ready
                    ? "success"
                    : e?.status === "Error"
                      ? "error"
                      : "")
              }
              role="status"
            >
              {live ? <Info /> : <CameraOff />}
              {e?.guidance}
            </div>
            <div className="checks">
              {checks.map(({ icon: Icon, name, value, ok }, i) => (
                <div key={name}>
                  <small>
                    <Icon />
                    {name}
                  </small>
                  <strong>
                    {live &&
                    frame &&
                    (i === 0 || i === 3 || o?.points.length) ? (
                      <>
                        <i
                          className={
                            ok
                              ? "good"
                              : i === 0
                                ? "bad"
                                : i === 3
                                  ? "orange"
                                  : "amber"
                          }
                        />
                        {value}
                      </>
                    ) : (
                      "—"
                    )}
                  </strong>
                </div>
              ))}
            </div>
            <div>
              <div className="row calibration">
                <span>
                  {!live
                    ? "Calibration"
                    : calibration?.recovery
                      ? "Rechecking pulse"
                      : (calibration?.progress ?? 0) >= 1
                        ? "Window collected"
                        : "Calibration"}
                  {live &&
                    calibration &&
                    " · " +
                      fmt(calibration.seconds, 1) +
                      " s" +
                      (calibration.recovery ? " + earlier data" : "")}
                </span>
                <span>{Math.floor((calibration?.progress ?? 0) * 100)}%</span>
              </div>
              <div className="track">
                <div
                  style={{ width: 100 * (calibration?.progress ?? 0) + "%" }}
                />
              </div>
              {interruption && !ready && (
                <small className="gap-note">
                  Last gap {fmt(interruption.gap, 2)} s · {interruption.reason}
                </small>
              )}
            </div>
          </article>
          <div className="signals">
            <div className="metrics">
              {metrics.map(
                ({ icon: Icon, title, unit, color, value, key }, i) => {
                  const before = history.at(-6)?.[key];
                  return (
                    <article key={title} className="metric">
                      <div className="row">
                        <h3>{title}</h3>
                        <b className={color}>
                          <Icon />
                        </b>
                      </div>
                      <div className="number">
                        {fmt(value)} <span>{unit}</span>
                      </div>
                      <small>
                        <i
                          className={
                            value == null
                              ? ""
                              : !ready
                                ? "orange"
                                : quality === "Good"
                                  ? "good"
                                  : "amber"
                          }
                        />
                        {i === 3
                          ? quality
                          : value == null
                            ? ready
                              ? "Collecting data"
                              : "Unavailable"
                            : quality + " signal"}
                        {value != null &&
                          before != null &&
                          " · " +
                            (value > before + 0.5
                              ? "↑"
                              : value < before - 0.5
                                ? "↓"
                                : "→")}
                        {i === 2 && " · RMSSD"}
                      </small>
                    </article>
                  );
                },
              )}
            </div>
            <article className="plots">
              <div className="row">
                <h2>
                  <AudioLines />
                  {resp ? "Breathing modulation" : "Pulse waveform"}{" "}
                  <small>{resp ? "ms" : "a.u."}</small>
                </h2>
                <select
                  aria-label="Waveform"
                  value={resp ? "Respiration" : "BVP"}
                  onChange={(ev) => setResp(ev.target.value === "Respiration")}
                >
                  <option>BVP</option>
                  <option>Respiration</option>
                </select>
              </div>
              <Chart
                data={resp ? (r?.resp ?? []) : (r?.trace.slice(-240) ?? [])}
                label={
                  resp
                    ? "Waiting for stable modulation"
                    : "Waiting for pulse signal"
                }
              />
              <div className="axis">
                <span>
                  {resp
                    ? "Earlier"
                    : r?.trace.length
                      ? "−" + fmt(Math.min(r.trace.length / 30, 8), 1) + " s"
                      : "−8 s"}
                </span>
                <span>{resp ? "Latest" : "Latest sample"}</span>
              </div>
              <div className="histories">
                {[
                  ["Heart rate", "bpm", "#e37c72"],
                  ["Signal quality", "/ 100", "#0d9488"],
                ].map(([name, unit, color], i) => (
                  <div key={name}>
                    <h3>
                      {name} <small>{unit}</small>
                    </h3>
                    <Chart
                      color={color}
                      min={i ? 0 : undefined}
                      max={i ? 100 : undefined}
                      data={history.map((a) => (i ? a.sqi : a.hr_bpm))}
                      label="No history yet"
                    />
                    <div className="axis">
                      <span>
                        −
                        {fmt(
                          (history.at(-1)?.time_s ?? 0) -
                            (history[0]?.time_s ?? 0) || 60,
                        )}{" "}
                        s
                      </span>
                      <span>Latest</span>
                    </div>
                  </div>
                ))}
              </div>
            </article>
          </div>
        </section>
        <article className="controls">
          <div className="timer">
            <Timer />
            {clock(e?.elapsed ?? 0)}
            <span>{live ? "Recording" : e?.status}</span>
          </div>
          <div className="actions">
            <button
              className="primary"
              disabled={busy}
              onClick={() => (live ? e.pause() : begin())}
            >
              {live ? <Pause /> : <Play fill="currentColor" />}
              {live
                ? "Pause"
                : paused
                  ? "Resume"
                  : busy
                    ? "Connecting…"
                    : e?.status === "Error"
                      ? "Retry camera"
                      : "Start measurement"}
            </button>
            {(live || paused) && (
              <button onClick={() => e?.stop()}>
                <Square />
                Stop
              </button>
            )}
            <button
              disabled={busy || (!live && !rows.length && !paused)}
              onClick={() => (rows.length ? open("Reset session") : reset())}
            >
              <RotateCcw />
              Reset
            </button>
          </div>
          <button disabled={!rows.length} onClick={() => open("Export")}>
            <Download />
            Export
            <ChevronDown />
          </button>
        </article>
        <footer>
          <span>
            <ShieldCheck />
            Video stays on this device. No images are saved.
          </span>
          <span>Research use only · Not for diagnosis</span>
        </footer>
      </main>
      {panel && e && (
        <div className="backdrop" onClick={() => open("")}>
          <article
            role="dialog"
            aria-label={panel}
            className="dialog"
            onClick={(ev) => ev.stopPropagation()}
          >
            <div className="row">
              <h2>{panel}</h2>
              <button aria-label="Close" onClick={() => open("")}>
                <X />
              </button>
            </div>
            {panel === "Reset session" && (
              <>
                <p>
                  Stop camera access and erase all measurements held in memory?
                </p>
                <button onClick={reset}>Erase session</button>
              </>
            )}
            {panel === "Export" && (
              <>
                <p>
                  Includes gaps, rejection reasons, pulse samples and intervals.
                  Save only on a trusted device.
                </p>
                {["CSV", "JSON"].map((f) => (
                  <button key={f} onClick={() => download(f)}>
                    Download {f}
                  </button>
                ))}
              </>
            )}
            {(panel === "Settings" || panel === "Research") && (
              <>
                {panel === "Settings" && (
                  <>
                    <label>
                      Camera
                      <select
                        value={device}
                        onChange={(ev) => {
                          setDevice(ev.target.value);
                          if (live) begin(ev.target.value);
                        }}
                      >
                        <option value="">System default</option>
                        {devices
                          .filter((d) => d.deviceId)
                          .map((d, i) => (
                            <option key={d.deviceId} value={d.deviceId}>
                              {d.label || "Camera " + (i + 1)}
                            </option>
                          ))}
                      </select>
                    </label>
                    <label>
                      Measurement regions
                      <input
                        type="checkbox"
                        checked={roi}
                        onChange={() => setRoi(!roi)}
                      />
                    </label>
                    <label>
                      Facial landmarks
                      <input
                        type="checkbox"
                        checked={mesh}
                        onChange={() => setMesh(!mesh)}
                      />
                    </label>
                  </>
                )}
                <label>
                  Extraction method
                  <select
                    value={e.options.mode}
                    onChange={(ev) => {
                      e.options.mode = ev.target.value;
                      if (live) begin();
                      render();
                    }}
                  >
                    {["Fusion", "POS", "CHROM", "GREEN"].map((n) => (
                      <option key={n}>{n}</option>
                    ))}
                  </select>
                </label>
                {panel === "Settings" && (
                  <>
                    <label>
                      Pulse range (bpm)
                      <span>
                        {(["low", "high"] as const).map((k) => (
                          <input
                            key={k}
                            aria-label={k}
                            disabled={live}
                            type="number"
                            min={k === "low" ? 36 : 120}
                            max={k === "low" ? 90 : 210}
                            defaultValue={e.options[k]}
                            onBlur={(ev) => {
                              const v = ev.target;
                              e.options[k] = Math.min(
                                +v.max,
                                Math.max(+v.min, Math.round(+v.value)),
                              );
                              v.value = String(e.options[k]);
                            }}
                          />
                        ))}
                      </span>
                    </label>
                    <p>
                      Pause to change range. Switching methods or cameras
                      restarts calibration. Pulse variability is derived from
                      optical pulses, distinct from ECG HRV. Breathing and
                      variability are exploratory. SQI is a heuristic, not an
                      accuracy probability.
                    </p>
                  </>
                )}
              </>
            )}
            {panel === "Research" && (
              <>
                <section className="diagnostics">
                  <h3>
                    {!live
                      ? "Recording inactive"
                      : issue ||
                        r?.reason ||
                        (ready ? "Pulse accepted" : "Collecting frames")}
                  </h3>
                  {live && (
                    <>
                      <p>
                        {fmt(calibration?.seconds, 1)} s usable in current
                        section
                        {calibration?.recovery &&
                          " · " +
                            fmt(calibration.previousSeconds, 1) +
                            " s before gap"}
                        {" · "}Longest gap {fmt(summary?.maxGap, 2)} s
                      </p>
                      {interruption && (
                        <p>
                          Last interruption at {clock(interruption.t)} ·{" "}
                          {interruption.reason} ({fmt(interruption.gap, 2)} s)
                        </p>
                      )}
                      <p>Rejected frames in the last 18 s</p>
                      {summary?.issues.length
                        ? summary.issues.map(([cause, n]) => (
                            <div key={cause} className="row">
                              <span>{cause}</span>
                              <strong>{n}</strong>
                            </div>
                          ))
                        : "None"}
                      <p>
                        Skin samples · {frame?.lighting ?? "No face"} ·
                        Background {fmt(frame?.background)} / 255
                      </p>
                      {names.map((name, i) => (
                        <div key={name} className="row">
                          <span>{name}</span>
                          <strong>
                            {frame?.pixels?.[i] ?? 0} px ·{" "}
                            {frame?.z[i] ? "Available" : "Excluded"}
                          </strong>
                        </div>
                      ))}
                      {r && Object.keys(r.factors).length > 0 && (
                        <>
                          <p>
                            Current section SQI factors · smaller values reduce
                            the score
                          </p>
                          {Object.entries(r.factors)
                            .sort((a, b) => a[1] - b[1])
                            .map(([name, v]) => (
                              <div key={name} className="row">
                                <span>{name}</span>
                                <strong>× {fmt(v, 2)}</strong>
                              </div>
                            ))}
                        </>
                      )}
                    </>
                  )}
                  {rejected.size > 0 && (
                    <>
                      <p>
                        Most frequent rejections this session · excluding
                        calibration
                      </p>
                      {[...rejected]
                        .sort((a, b) => b[1] - a[1])
                        .slice(0, 3)
                        .map(([reason, n]) => (
                          <div className="row" key={reason}>
                            <span>{reason}</span>
                            <strong>{n} updates</strong>
                          </div>
                        ))}
                    </>
                  )}
                </section>
                <p>
                  Candidate frequencies are diagnostics and may be rejected. A
                  method change restarts capture.
                </p>
                <p>
                  {fmt(e.fps, 1)} fps · {fmt(e.latency, 1)} ms tracking +
                  sampling · {e.dropped} skipped presentations ·{" "}
                  {fmt(r?.missing == null ? null : r.missing * 100)}% missing
                </p>
                <p>
                  Motion {fmt(frame?.motion, 3)} frame/s · Light{" "}
                  {fmt(frame?.light)} / 255 · Leading {r?.selected || "—"} ·
                  Usable {fmt(coverage(rows)["Valid %"])}%
                </p>
                <p>
                  Interval {fmt(r?.interval)} ms · SDNN {fmt(r?.sdnn)} ms ·
                  Breathing regularity {fmt(r?.regularity)} / 100
                </p>
                <table>
                  <thead>
                    <tr>
                      {[
                        "Region",
                        "Method",
                        "bpm",
                        "SNR dB",
                        "Score",
                        "Gate",
                      ].map((h) => (
                        <th key={h}>{h}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {r?.list.map((c) => (
                      <tr key={c.roi + c.mode}>
                        <td>{names[c.roi]}</td>
                        <td>{c.mode}</td>
                        <td>{c.bpm}</td>
                        <td>{fmt(c.snr, 1)}</td>
                        <td>{fmt(c.score * 100)}</td>
                        <td>{c.reason || "Pass"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <p>Forehead RGB · last 5 seconds</p>
                <div className="rgb">
                  {["#da6557", "#0b9972", "#5581cc"].map((color, i) => (
                    <Chart
                      key={color}
                      color={color}
                      data={e.frames
                        .filter((a) => e.elapsed - a.t <= 5)
                        .map((a) => a.z[0]?.[i] ?? null)}
                      label={i ? "" : "No samples"}
                    />
                  ))}
                </div>
                {[
                  ["Raw projection", candidate?.raw],
                  ["Filtered pulse", candidate?.filtered],
                  [
                    "Power · " + e.options.low + "–" + e.options.high + " bpm",
                    candidate?.spec,
                  ],
                ].map(([label, data]) => (
                  <div key={String(label)}>
                    {String(label)}
                    <Chart data={(data as number[]) ?? []} label="No samples" />
                  </div>
                ))}
                <h3>Recent rejections</h3>
                {rows
                  .filter((a) => a.missing)
                  .slice(-5)
                  .map((a) => (
                    <div key={a.time_s}>
                      {clock(a.time_s)} · {a.reason}
                    </div>
                  ))}
              </>
            )}
            {panel === "Validation" && (
              <>
                <p>
                  Import a synchronized reference CSV with header{" "}
                  <code>time_s,hr_bpm</code>. Use elapsed session seconds
                  excluding pauses. Match once within ±0.5 s. Error is camera
                  minus reference in bpm.
                </p>
                <input
                  type="file"
                  accept=".csv"
                  onChange={async (ev) => {
                    const file = ev.target.files?.[0];
                    if (file)
                      try {
                        setReport(validate(rows, await file.text()));
                      } catch (err) {
                        setReport(String(err));
                      }
                  }}
                />
                {typeof report === "string" && report && <p>{report}</p>}
                {Object.entries(
                  typeof report === "string" ? coverage(rows) : report,
                ).map(([k, v]) => (
                  <label key={k}>
                    {k}
                    <strong>{fmt(v, 2)}</strong>
                  </label>
                ))}
                <p>
                  Limits of agreement use bias ± 1.96 sample SD. Results
                  describe matched observations at import. Overlapping windows
                  are correlated.
                </p>
              </>
            )}
          </article>
        </div>
      )}
    </>
  );
}
createRoot(document.getElementById("root")!).render(<App />);
