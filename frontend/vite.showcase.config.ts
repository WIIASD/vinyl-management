import fs from "node:fs";
import path from "node:path";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

function renameShowcaseHtml() {
  return {
    name: "rename-showcase-html",
    closeBundle() {
      const outDir = path.resolve(__dirname, "dist-showcase");
      const src = path.join(outDir, "showcase.html");
      const dst = path.join(outDir, "index.html");
      if (fs.existsSync(src)) {
        fs.renameSync(src, dst);
      }
    },
  };
}

export default defineConfig({
  base: "./",
  plugins: [react(), renameShowcaseHtml()],
  define: {
    __IS_SHOWCASE__: JSON.stringify(true),
  },
  build: {
    outDir: "dist-showcase",
    emptyOutDir: true,
    rollupOptions: {
      input: path.resolve(__dirname, "showcase.html"),
    },
  },
});
