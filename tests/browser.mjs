import { chromium } from "playwright";
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { execFileSync } from "node:child_process";
mkdirSync(".qa", { recursive: true });
import { preview } from "vite";
const server = await preview({
  preview: { host: "127.0.0.1", port: 4831, strictPort: true },
});
const browser = await chromium.launch({
  channel: "chrome",
  args: [
    "--use-fake-device-for-media-stream",
    "--use-fake-ui-for-media-stream",
    "--enable-unsafe-swiftshader",
  ],
});
try {
  const page = await browser.newPage();
  page.on("pageerror", (e) => console.error(e));
  page.on("console", (m) => {
    if (m.type() === "error") console.error(m.text());
  });
  await page.goto("http://127.0.0.1:4831/");
  const click = (name) =>
    page.getByRole("button", { name, exact: true }).click();
  await page.getByText("Start measurement").waitFor();
  for (const [width, height] of [
    [1440, 900],
    [1366, 768],
    [1280, 720],
    [390, 844],
  ]) {
    await page.setViewportSize({ width, height });
    await page.screenshot({ path: ".qa/" + width + ".png", fullPage: true });
    const [w, h] = await page.evaluate(() => [
      document.documentElement.scrollWidth,
      document.documentElement.scrollHeight,
    ]);
    console.log(width, w, h);
    assert.ok(w <= width && (width < 900 || h <= height));
  }
  // Independent worker smoke test, never injected into the application UI.
  const asset = (await import("node:fs"))
    .readdirSync("dist/assets")
    .find((f) => f.startsWith("analyze-"));
  const result = await page.evaluate(
    (asset) =>
      new Promise((resolve, reject) => {
        const worker = new Worker("/assets/" + asset);
        worker.onerror = reject;
        worker.onmessage = ({ data }) => {
          worker.terminate();
          resolve(data.hr);
        };
        const frames = Array.from({ length: 360 }, (_, i) => {
          const t = i / 30,
            p = Math.sin(2 * Math.PI * 1.5 * t);
          return {
            t,
            x: 0.5,
            y: 0.5,
            z: [0, 1, 2].map((k) => [155 + 0.4 * p + k, 105 + p, 80 + 0.1 * p]),
            light: 105,
            motion: 0,
            reason: "",
          };
        });
        worker.postMessage({
          frames,
          options: { mode: "Fusion", low: 42, high: 180 },
        });
      }),
    asset,
  );
  assert.ok(Math.abs(result - 90) < 1);
  await click("Settings");
  await page.getByLabel("Keep numeric research inputs for replay").check();
  await click("Close");
  await click("Start measurement");
  await page
    .getByText("Camera connected")
    .waitFor({ state: "attached", timeout: 20000 });
  await page.waitForTimeout(2300);
  assert.equal(
    await page.locator(".calibration span").last().innerText(),
    "0%",
  );
  await click("Developer");
  await page.getByText("Rejected frames in the last 30 s").waitFor();
  assert.ok(
    (await page.locator(".diagnostics").first().innerText()).includes(
      "Center your face",
    ),
  );
  await click("Close");
  assert.equal(await page.locator(".number").first().innerText(), "— bpm");
  const track = await page.evaluateHandle(
    () => document.querySelector("video").srcObject.getVideoTracks()[0],
  );
  await click("Pause");
  assert.equal(await track.evaluate((t) => t.readyState), "ended");
  await click("Export");
  const saved = page.waitForEvent("download");
  await click("Download JSON");
  const data = JSON.parse(
    (await import("node:fs")).readFileSync(await (await saved).path(), "utf8"),
  );
  assert.ok(
    data.length &&
      data.every((r) => r.missing && r.hr_bpm === null && r.reason),
  );
  assert.ok(
    data.some(
      (r) => r.frame_issues.includes("Center your face") && r.longest_gap_s > 0,
    ),
  );
  await click("Export");
  const replay = page.waitForEvent("download");
  await page.getByText(/Download research inputs/).click();
  const replayPath = await (await replay).path();
  const log = JSON.parse(
    (await import("node:fs")).readFileSync(replayPath, "utf8"),
  );
  assert.equal(log.settings.length, log.updates.length);
  assert.equal(log.settings[0].mode, "Fusion");
  const replayOutput = execFileSync(
    process.execPath,
    ["--experimental-strip-types", "tests/replay.mjs", replayPath],
    { encoding: "utf8" },
  );
  assert.match(replayOutput, /'Valid %': 0/);
  assert.ok(
    log.inputs.length > 0 &&
      log.inputs.every(
        (x) => x.frame.reason && !x.frame.images && !x.frame.points,
      ),
  );
  await click("Reset");
  await click("Erase session");
  assert.ok(await page.getByRole("button", { name: "Export" }).isDisabled());
} finally {
  await browser.close();
  server.httpServer.close();
}
