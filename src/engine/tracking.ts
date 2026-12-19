import {
  FaceLandmarker,
  FilesetResolver,
  type NormalizedLandmark as P,
} from "@mediapipe/tasks-vision";
import type { Frame } from "./signal";
import {
  facialPatches,
  outline,
  samplePatch,
  motionSpeed,
  checkLighting,
  type Patch,
} from "./regions";
export async function loadTracker() {
  const files = await FilesetResolver.forVisionTasks("/wasm");
  return FaceLandmarker.createFromOptions(files, {
    baseOptions: { modelAssetPath: "/face_landmarker.task" },
    runningMode: "VIDEO",
    numFaces: 2,
  });
}
export type Overlay = { points: P[]; polys: number[][][] };
export class Tracker {
  canvas = document.createElement("canvas");
  ctx = this.canvas.getContext("2d", { willReadFrequently: true })!;
  patches?: Patch[];
  faces: P[][] = [];
  stamp = -1;
  motion = 0;
  sample(
    video: HTMLVideoElement,
    model: FaceLandmarker,
    t: number,
  ): { frame: Frame; overlay: Overlay } {
    const w = Math.min(640, video.videoWidth),
      h = Math.round((w * video.videoHeight) / video.videoWidth);
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
    const ctx = this.ctx;
    ctx.drawImage(video, 0, 0, w, h);
    const update = t - this.stamp >= 0.055;
    const delta = t - this.stamp;
    const prior = this.faces.length === 1 ? this.faces[0] : undefined;
    if (update) {
      this.faces = model.detectForVideo(
        this.canvas,
        performance.now(),
      ).faceLandmarks;
      this.stamp = t;
    }
    const frame: Frame = {
      t,
      x: 0,
      y: 0,
      z: [],
      light: 0,
      motion: 0,
      reason: "",
    };
    const overlay: Overlay = { points: [], polys: [] };
    if (this.faces.length !== 1) {
      frame.reason = this.faces.length
        ? "Only one face in view, please"
        : "Center your face in the guide";
      if (this.faces.length > 1) frame.recoverable = false;
      this.patches = undefined;
      this.motion = 0;
      return { frame, overlay };
    }
    const p = this.faces[0];
    overlay.points = p;
    const dx = (p[454].x - p[234].x) * w,
      dy = (p[454].y - p[234].y) * h;
    const width = Math.hypot(dx, dy),
      height = p[152].y - p[10].y;
    const x = (frame.x = p[1].x),
      y = (frame.y = p[1].y);
    if (update) {
      this.motion = prior ? motionSpeed(p, prior, delta) : 0;
      this.patches = facialPatches(p, w, h, this.patches, delta);
    }
    frame.motion = this.motion;
    const yaw = Math.abs(((x - (p[234].x + p[454].x) / 2) * w) / width);
    const pitch = (y - p[10].y) / height;
    const lights: number[] = [];
    frame.pixels = [];
    for (const patch of this.patches ?? []) {
      overlay.polys.push(outline(patch, w, h));
      const radius = Math.ceil(Math.max(patch.rx, patch.ry)) + 1;
      const left = Math.floor(patch.x) - radius,
        top = Math.floor(patch.y) - radius,
        size = radius * 2;
      if (
        patch.rx < 1 ||
        patch.ry < 1 ||
        left < 0 ||
        top < 0 ||
        left + size > w ||
        top + size > h
      ) {
        frame.z.push(null);
        frame.pixels.push(0);
        lights.push(0);
        continue;
      }
      const region = samplePatch(
        ctx.getImageData(left, top, size, size).data,
        size,
        { ...patch, x: patch.x - left, y: patch.y - top },
      );
      frame.z.push(region.rgb);
      frame.pixels.push(region.count);
      lights.push(region.light);
    }
    // Average a small background patch instead of using a single pixel.
    frame.background = Math.max(
      ...[0.06, 0.94].map((u) => {
        const pixels = ctx.getImageData(w * u - 6, h * 0.35 - 6, 12, 12).data;
        let sum = 0;
        for (let i = 0; i < pixels.length; i += 4)
          sum +=
            0.299 * pixels[i] + 0.587 * pixels[i + 1] + 0.114 * pixels[i + 2];
        return sum / 144;
      }),
    );
    const illumination = checkLighting(lights, frame.background);
    frame.light = illumination.light;
    frame.lighting = illumination.lighting;
    frame.reason =
      height < 0.37
        ? "Move closer to the camera"
        : height > 0.9
          ? "Move slightly farther away"
          : Math.abs(x - 0.5) > 0.17 || Math.abs(y - 0.53) > 0.19
            ? "Center your face in the guide"
            : yaw > 0.14 ||
                Math.abs(dy / width) > 0.24 ||
                pitch < 0.43 ||
                pitch > 0.74
              ? "Look straight at the camera"
              : illumination.reason ||
                (this.motion > 0.16
                  ? "Keep your head still"
                  : frame.z.filter(Boolean).length < 2
                    ? "Uncover your cheeks and forehead"
                    : "");
    // A single tracked face and usable skin geometry are required on both
    // sides of a short movement or lighting event.
    if (
      frame.reason &&
      frame.z.filter(Boolean).length >= 2 &&
      (frame.reason === "Keep your head still" ||
        frame.reason === illumination.reason)
    )
      frame.recoverable = true;
    return { frame, overlay };
  }
}
