import type { Frame, Result } from "./signal.ts";

export function lowestFactor(r?: Result) {
  return (
    Object.entries(r?.factors ?? {}).sort((a, b) => a[1] - b[1])[0]?.[0] ?? ""
  );
}

export function guidance(frame: Frame, r?: Result) {
  if (frame.reason) return frame.reason;
  if (r?.hr)
    return r.recovery
      ? "Pulse confirmed after a brief interruption"
      : "Signal detected. Maintain your position";
  const reason = r?.reason ?? "";
  if (frame.lighting === "Backlit")
    return "Bright background · Face the window or add light in front";
  if (reason === "Collecting after interruption")
    return "Hold still while we check the new signal against the earlier one";
  if (!reason || reason.startsWith("Collecting"))
    return "Hold still while we collect your pulse";
  switch (reason) {
    case "Weak pulse signal":
      switch (lowestFactor(r)) {
        case "timing":
          return "Uneven frame timing · Close other camera apps";
        case "lighting":
          return "Light is changing · Use steady front lighting";
        case "motion":
          return "Motion is affecting the pulse · Rest your head";
        case "coverage":
          return "Frames missing · Keep your whole face visible";
        case "agreement":
          return "Low agreement · Check for glare on cheeks and forehead";
        default:
          return "Weak pulse pattern · Try brighter, diffuse front light";
      }
    case "Too many missing frames":
      return "Too many gaps · Keep your face visible and close other camera apps";
    case "Regions disagree":
    case "Keep cheeks and forehead visible":
      return "Check for glare or shadows on both cheeks and forehead";
    case "Algorithms disagree":
    case "Competing components":
    case "Analysis windows disagree":
    case "Competing pulse rates":
    case "Competing peaks":
      return "Competing pulse patterns · Hold still under steady light";
    case "Periodic motion or lighting":
      return "Rhythmic interference · Avoid movement and flickering lights";
    case "Earlier section unreliable":
    case "Pulse changed across interruption":
      return "Signal changed · Collecting a fresh 10 s window";
    case "Poor periodicity":
    case "Broad spectrum":
    case "Amplitude out of range":
      return "No clear pulse pattern · Try brighter, diffuse front light";
    default:
      return reason;
  }
}
