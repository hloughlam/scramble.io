import type { Server } from "node:http";
import { createRuntime, listen } from "./runtime.js";

const port = Number.parseInt(process.env.PORT ?? "3000", 10);
const host = process.env.HOST ?? "0.0.0.0";

if (!Number.isFinite(port) || port <= 0) {
  throw new Error(`Invalid PORT: ${process.env.PORT}`);
}

const runtime = createRuntime();
const server: Server = listen(runtime, port, host);

server.on("listening", () => {
  console.log(`listening on http://${host}:${port}`);
});

let shuttingDown = false;

function shutdown(signal: string): void {
  if (shuttingDown) {
    return;
  }
  shuttingDown = true;
  console.log(`received ${signal}, shutting down`);
  runtime.stopAccepting();
  runtime.broadcast({ type: "server_restarting" });

  setTimeout(() => {
    runtime.closeAll();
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
