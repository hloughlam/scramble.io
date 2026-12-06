import { createAdaptorServer } from "@hono/node-server";
import type { Server } from "node:http";
import { createApp } from "./http.js";
import {
  attachWebSockets,
  broadcast,
  closeAll,
  stopAccepting,
} from "./ws.js";

const port = Number.parseInt(process.env.PORT ?? "3000", 10);
const host = process.env.HOST ?? "0.0.0.0";

if (!Number.isFinite(port) || port <= 0) {
  throw new Error(`Invalid PORT: ${process.env.PORT}`);
}

const server = createAdaptorServer({ fetch: createApp().fetch }) as Server;
attachWebSockets(server);

server.listen(port, host, () => {
  console.log(`listening on http://${host}:${port}`);
});

let shuttingDown = false;

function shutdown(signal: string): void {
  if (shuttingDown) {
    return;
  }
  shuttingDown = true;
  console.log(`received ${signal}, shutting down`);
  stopAccepting();
  broadcast({ type: "server_restarting" });

  setTimeout(() => {
    closeAll();
    server.close((error) => {
      process.exit(error ? 1 : 0);
    });
  }, 200).unref();

  setTimeout(() => {
    process.exit(0);
  }, 2000).unref();
}

process.on("SIGTERM", () => {
  shutdown("SIGTERM");
});

process.on("SIGINT", () => {
  shutdown("SIGINT");
});
