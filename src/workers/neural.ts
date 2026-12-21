import * as ort from "onnxruntime-web/webgpu";
import {
  prepareClip,
  neuralRate,
  stride,
  type Network,
  type NeuralPoint,
  type NeuralReadings,
} from "../engine/neural";
import type { Options } from "../engine/signal";
ort.env.wasm.numThreads = self.crossOriginIsolated
  ? Math.min(4, Math.max(1, (navigator.hardwareConcurrency || 2) - 2))
  : 1;
ort.env.wasm.wasmPaths = self.location.origin + "/wasm/";
const sessions = new Map<Network, ort.InferenceSession>();
const history: Record<Network, NeuralPoint[]> = {
  EfficientPhys: [],
  TSCAN: [],
};
const expected = {
  EfficientPhys: [
    1.42684376, 1.40402174, 1.35386741, 1.39151621, 1.3445642, 1.36167741,
    1.23702133, 1.26515603, 1.17030358, 0.90826517,
  ],
  TSCAN: [
    1.55438876, 1.42436552, 1.42812979, 1.27585125, 1.43000269, 1.44766188,
    1.21071792, 1.67104912, 1.45317876, 1.66723347,
  ],
};
async function run(name: Network, values: Float32Array) {
  const session = sessions.get(name)!;
  const x = new ort.Tensor(
    "float32",
    values,
    name === "TSCAN" ? [10, 6, 72, 72] : [11, 3, 72, 72],
  );
  const { pulse } = await session.run({ clip: x });
  const out = Array.from(pulse.data as Float32Array);
  pulse.dispose();
  x.dispose();
  if (out.length !== 10 || !out.every(Number.isFinite))
    throw Error("Unexpected neural output");
  return out;
}
type Init = { files: [Network, ArrayBuffer][] };
type Clip = {
  times: number[];
  images: Uint8Array[];
  options: Options;
  epoch: number;
};
self.onmessage = async ({ data }: { data: Init | Clip }) => {
  try {
    if ("files" in data) {
      const errors: Record<string, number> = {};
      const gpu = (
        navigator as Navigator & {
          gpu?: {
            requestAdapter: () => Promise<{
              isFallbackAdapter?: boolean;
              info?: { isFallbackAdapter?: boolean };
            } | null>;
          };
        }
      ).gpu;
      const adapter = await gpu?.requestAdapter().catch(() => null);
      const useGPU =
        !!adapter &&
        !adapter.isFallbackAdapter &&
        !adapter.info?.isFallbackAdapter;
      const providers: string[] = [];
      for (const [name, bytes] of data.files) {
        const vector = Float32Array.from(
          { length: stride * (name === "TSCAN" ? 20 : 11) },
          (_, i) => ((i % 251) - 125) / 125,
        );
        for (const backend of useGPU ? ["webgpu", "wasm"] : ["wasm"]) {
          try {
            const session = await ort.InferenceSession.create(bytes, {
              executionProviders:
                backend === "webgpu" ? ["webgpu", "wasm"] : ["wasm"],
            });
            sessions.set(name, session);
            const out = await run(name, vector);
            errors[name] = Math.max(
              ...out.map((v, i) => Math.abs(v - expected[name][i])),
            );
            if (errors[name] > 0.0005)
              throw Error(name + " failed PyTorch parity check");
            providers.push(
              backend === "webgpu"
                ? "WebGPU + WASM"
                : "WASM × " + ort.env.wasm.numThreads,
            );
            break;
          } catch (error) {
            await sessions.get(name)?.release();
            sessions.delete(name);
            if (backend === "wasm") throw error;
          }
        }
      }
      self.postMessage({
        ready: true,
        errors,
        provider: [...new Set(providers)].join(", "),
      });
      return;
    }
    const results: NeuralReadings = {};
    const start = performance.now();
    for (const name of sessions.keys()) {
      const values = prepareClip(data.images, name);
      const out = await run(name, values);
      const points = history[name];
      const delta = data.times[0] - (points.at(-1)?.t ?? -Infinity);
      if (delta > 0.12 || delta <= 0 || epoch !== data.epoch) points.length = 0;
      out.forEach((v, i) => points.push({ v, t: data.times[i] }));
      while (points.length && points.at(-1)!.t - points[0].t > 18)
        points.shift();
      results[name] = {
        ...neuralRate(points, data.options),
        latency: performance.now() - start,
      };
    }
    epoch = data.epoch;
    self.postMessage({ epoch, results });
  } catch (e) {
    self.postMessage({ error: e instanceof Error ? e.message : String(e) });
  }
};
let epoch = -1;
