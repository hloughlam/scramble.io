import { useEffect, useState } from "react";
import type { ServerMessage } from "../shared/protocol.js";
import { connect } from "./ws.js";

type Status = "connecting" | "connected" | "restarting" | "closed";

export function App() {
  const [status, setStatus] = useState<Status>("connecting");
  const [lastMessage, setLastMessage] = useState<ServerMessage | null>(null);
  const [serverNow, setServerNow] = useState<number | null>(null);

  useEffect(() => {
    const socket = connect((message) => {
      setLastMessage(message);
      if (message.type === "connected") {
        setStatus("connected");
      }
      if (message.type === "pong") {
        setStatus("connected");
        setServerNow(message.serverNow);
      }
      if (message.type === "server_restarting") {
        setStatus("restarting");
      }
    });

    socket.addEventListener("close", () => {
      setStatus((current) => (current === "restarting" ? current : "closed"));
    });

    return () => {
      socket.close();
    };
  }, []);

  return (
    <main className="mx-auto flex min-h-screen max-w-lg flex-col justify-center gap-6 px-6">
      <div>
        <p className="text-sm text-zinc-500">Phase 0 scaffold</p>
        <h1 className="text-2xl font-semibold tracking-tight text-zinc-900">
          scramble.io
        </h1>
      </div>
      <dl className="grid gap-3 rounded-lg border border-zinc-200 bg-zinc-50 p-4 text-sm">
        <div className="flex justify-between gap-4">
          <dt className="text-zinc-500">WebSocket</dt>
          <dd className="font-medium text-zinc-900">{status}</dd>
        </div>
        <div className="flex justify-between gap-4">
          <dt className="text-zinc-500">Last message</dt>
          <dd className="font-medium text-zinc-900">
            {lastMessage?.type ?? "—"}
          </dd>
        </div>
        <div className="flex justify-between gap-4">
          <dt className="text-zinc-500">Server time</dt>
          <dd className="font-medium text-zinc-900">
            {serverNow ?? "—"}
          </dd>
        </div>
      </dl>
    </main>
  );
}
