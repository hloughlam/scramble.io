import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const serverPort = process.env.PORT ?? "3000";
const serverHost = process.env.HOST === "0.0.0.0" ? "127.0.0.1" : (process.env.HOST ?? "127.0.0.1");

export default defineConfig({
  plugins: [react(), tailwindcss()],
  build: {
    outDir: "dist/client",
    emptyOutDir: true,
  },
  server: {
    proxy: {
      "/health": {
        target: `http://${serverHost}:${serverPort}`,
      },
      "/ws": {
        target: `ws://${serverHost}:${serverPort}`,
        ws: true,
      },
    },
  },
});
