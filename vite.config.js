import tailwindcss from "@tailwindcss/vite";
import { cpSync } from "node:fs";
cpSync("node_modules/@mediapipe/tasks-vision/wasm", "public/wasm", {
  recursive: true,
});
export default { plugins: [tailwindcss()] };
