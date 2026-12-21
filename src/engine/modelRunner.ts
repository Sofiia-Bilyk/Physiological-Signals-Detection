import { networks, type Network, type NeuralReadings, stride } from "./neural";
import type { Options } from "./signal";
import type { Tracker, Overlay } from "./tracking";

export class ModelRunner {
  names: Network[] = [];
  localFiles: File[] = [];
  status = "Off";
  provider = "";
  results: NeuralReadings = {};
  private worker?: Worker;
  private epoch = 0;
  private ready = false;
  private busy = false;
  private images: Uint8Array[] = [];
  private times: number[] = [];
  private crop?: CanvasRenderingContext2D;
  private box?: number[];
  private last = -1;
  private generation = 0;
  clear() {
    this.epoch++;
    this.images = [];
    this.times = [];
    this.results = {};
    this.box = undefined;
    this.crop?.clearRect(0, 0, 72, 72);
  }
  stop() {
    this.generation++;
    this.worker?.terminate();
    this.worker = undefined;
    this.clear();
    this.last = -1;
    this.ready = false;
    this.busy = false;
    this.status = "Off";
  }
  async start() {
    this.stop();
    if (!this.names.length) return;
    this.status = "Checking local models…";
    const id = this.generation;
    const error = (message: string) => {
      if (this.generation !== id) return;
      this.stop();
      this.status = "Model unavailable · " + message.slice(0, 140);
    };
    try {
      const files: [Network, ArrayBuffer][] = [];
      for (const name of this.names) {
        if (!networks.includes(name)) throw Error("Unknown model");
        const file = this.localFiles.find((f) => f.name === name + ".onnx");
        if (file) files.push([name, await file.arrayBuffer()]);
        else if (
          import.meta.env.DEV &&
          ["127.0.0.1", "localhost", "[::1]"].includes(location.hostname)
        ) {
          const res = await fetch("/.qa/models/" + name + ".onnx", {
            cache: "no-store",
          });
          if (!res.ok || res.headers.get("content-type")?.includes("html"))
            throw Error("Choose " + name + ".onnx in Settings");
          files.push([name, await res.arrayBuffer()]);
        } else throw Error("Choose " + name + ".onnx in Settings");
      }
      if (this.generation !== id) return;
      const worker = (this.worker = new Worker(
        new URL("../workers/neural.ts", import.meta.url),
        { type: "module" },
      ));
      worker.onerror = () => error("Check WASM support and local files");
      worker.onmessage = ({ data }) => {
        if (id !== this.generation) return;
        if (data.error) {
          error(data.error);
          return;
        }
        if (data.ready) {
          this.ready = true;
          this.provider = data.provider;
          this.status = "Verified · " + this.provider;
          return;
        }
        this.busy = false;
        if (data.epoch === this.epoch) {
          this.results = data.results;
          this.status = "Running · " + this.provider;
        }
      };
      worker.postMessage(
        { files },
        files.map((x) => x[1]),
      );
    } catch (e) {
      error(e instanceof Error ? e.message : "Failed to load model");
    }
  }
  sample(tracker: Tracker, overlay: Overlay, t: number, options: Options) {
    if (!this.ready || t - this.last < 0.023) return;
    if (this.last >= 0 && t - this.last > 0.12) this.clear();
    this.last = t;
    const { canvas } = tracker,
      w = canvas.width,
      h = canvas.height;
    const p = overlay.points;
    if (!p.length) return;
    // Use a stable enlarged face crop for each short clip. Only the current
    // eleven 72px frames are needed for streaming temporal differences.
    const span =
      Math.max((p[152].y - p[10].y) * h, (p[454].x - p[234].x) * w) * 1.5;
    const size = Math.min(w, h, span);
    const left = Math.max(
      0,
      Math.min(w - size, ((p[234].x + p[454].x) * w) / 2 - size / 2),
    );
    const top = Math.max(
      0,
      Math.min(h - size, ((p[10].y + p[152].y) * h) / 2 - size / 2),
    );
    if (!this.crop) {
      const c = document.createElement("canvas");
      c.width = 72;
      c.height = 72;
      this.crop = c.getContext("2d", { willReadFrequently: true })!;
    }
    if (!this.box) this.box = [left, top, size];
    const [x, y, s] = this.box;
    if (
      Math.hypot(left - x, top - y) > s * 0.12 ||
      Math.abs(size - s) > s * 0.12
    ) {
      this.clear();
      return;
    }
    this.crop.drawImage(canvas, x, y, s, s, 0, 0, 72, 72);
    const rgba = this.crop.getImageData(0, 0, 72, 72).data;
    const image = new Uint8Array(stride);
    for (let i = 0, j = 0; i < rgba.length; i += 4) {
      image[j++] = rgba[i];
      image[j++] = rgba[i + 1];
      image[j++] = rgba[i + 2];
    }
    this.images.push(image);
    this.times.push(t);
    if (this.images.length === 11) {
      if (this.busy) {
        this.clear();
        this.status = "Inference too slow · try one model";
        return;
      }
      this.busy = true;
      const images = this.images,
        times = this.times;
      this.images = [image.slice()];
      this.times = [t];
      this.worker!.postMessage(
        { images, times, options, epoch: this.epoch },
        images.map((a) => a.buffer),
      );
    }
  }
}
