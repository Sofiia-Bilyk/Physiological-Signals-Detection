import tailwindcss from "@tailwindcss/vite";
import { cpSync, copyFileSync } from "node:fs";
cpSync("node_modules/@mediapipe/tasks-vision/wasm", "public/wasm", {
  recursive: true,
});
for (const ext of ["wasm", "mjs"]) {
  const file = "ort-wasm-simd-threaded.jsep." + ext;
  copyFileSync(
    "node_modules/onnxruntime-web/dist/" + file,
    "public/wasm/" + file,
  );
}
const headers = {
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Embedder-Policy": "require-corp",
};
// ORT also references its binary by URL inside the worker. Reuse the
// public path so Vite doesn't ship a second 21 MB copy under assets/.
const rollupOptions = {
  output: {
    assetFileNames: (file) =>
      file.names?.includes("ort-wasm-simd-threaded.jsep.wasm")
        ? "wasm/[name][extname]"
        : "assets/[name]-[hash][extname]",
  },
};
export default {
  plugins: [tailwindcss()],
  optimizeDeps: { include: ["onnxruntime-web/webgpu"] },
  server: { headers, watch: { ignored: ["**/.qa/**"] } },
  preview: { headers },
  build: { rollupOptions },
  worker: { format: "es", rollupOptions },
};
