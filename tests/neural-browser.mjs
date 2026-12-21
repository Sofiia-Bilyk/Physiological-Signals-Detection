// Requires locally converted research models. No camera is opened.
import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { preview } from "vite";
import { chromium } from "playwright";
const server = await preview({
  preview: { host: "127.0.0.1", port: 4834, strictPort: true },
});
const browser = await chromium.launch({ channel: "chrome" });
try {
  const page = await browser.newPage();
  page.on("pageerror", console.error);
  page.on("console", (m) => {
    if (m.type() === "error") console.error(m.text());
  });
  await page.goto("http://127.0.0.1:4834");
  await page.getByRole("button", { name: "Settings" }).click();
  await page.getByLabel("EfficientPhys", { exact: true }).check();
  await page.getByLabel("TSCAN", { exact: true }).check();
  await page
    .getByLabel("Local model files")
    .setInputFiles([".qa/models/EfficientPhys.onnx", ".qa/models/TSCAN.onnx"]);
  const asset = readdirSync("dist/assets").find((f) =>
    /^neural-.*\.js$/.test(f),
  );
  assert.ok(asset);
  const result = await page
    .getByLabel("Local model files")
    .evaluate(async (input, asset) => {
      const worker = new Worker("/assets/" + asset, { type: "module" });
      const run = (data) =>
        new Promise((resolve, reject) => {
          const timer = setTimeout(
            () => reject(Error("Worker timeout")),
            20000,
          );
          worker.onerror = (e) => {
            clearTimeout(timer);
            reject(Error(e.message));
          };
          worker.onmessage = (e) => {
            clearTimeout(timer);
            e.data.error ? reject(Error(e.data.error)) : resolve(e.data);
          };
          worker.postMessage(data);
        });
      const files = await Promise.all(
        [...input.files].map(async (f) => [
          f.name.split(".")[0],
          await f.arrayBuffer(),
        ]),
      );
      const parity = await run({ files });
      const times = [];
      let last;
      for (let block = 0; block < 33; block++) {
        const ts = Array.from({ length: 11 }, (_, i) => (block * 10 + i) / 30);
        // Spatial texture probe for throughput, not a physiological benchmark.
        const images = ts.map((t) =>
          Uint8Array.from(
            { length: 72 * 72 * 3 },
            (_, i) =>
              80 + ((i * 7) % 101) + Math.round(3 * Math.sin(t * 8 + (i % 3))),
          ),
        );
        const start = performance.now();
        last = await run({
          images,
          times: ts,
          options: { mode: "Fusion", low: 42, high: 180 },
          epoch: 1,
        });
        times.push(performance.now() - start);
      }
      worker.terminate();
      return {
        parity,
        avgMs: times.reduce((s, v) => s + v, 0) / times.length,
        p95: times.sort((a, b) => a - b)[31],
        last: last.results,
      };
    }, asset);
  console.log(result);
  for (const name of ["EfficientPhys", "TSCAN"]) {
    assert.ok(result.parity.errors[name] < 0.0005);
    assert.ok(result.last[name].time > 10);
    assert.notEqual(result.last[name].reason, "Collecting model output");
  }
} finally {
  await browser.close();
  server.httpServer.close();
}
