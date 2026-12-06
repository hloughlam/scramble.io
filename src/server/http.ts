import { existsSync } from "node:fs";
import path from "node:path";
import { serveStatic } from "@hono/node-server/serve-static";
import { Hono } from "hono";

const clientDir = "dist/client";

export function createApp(): Hono {
  const app = new Hono();

  app.get("/health", (c) => c.json({ ok: true }));

  const indexPath = path.join(process.cwd(), clientDir, "index.html");
  if (existsSync(indexPath)) {
    app.use("/*", serveStatic({ root: clientDir }));
    app.get("*", serveStatic({ path: `${clientDir}/index.html` }));
  }

  return app;
}
