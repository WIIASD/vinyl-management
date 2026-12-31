import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  define: {
    __IS_SHOWCASE__: JSON.stringify(false),
  },
  server: {
    port: 5174,
    proxy: {
      "/api": "http://localhost:7577",
    },
  },
  test: {
    globals: true,
    environment: "jsdom",
    setupFiles: "./src/setupTests.ts",
  },
});
