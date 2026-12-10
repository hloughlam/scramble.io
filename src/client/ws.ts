import {
  parseServerMessage,
  type ClientMessage,
  type ServerMessage,
} from "../shared/protocol.js";

export const PING_INTERVAL_MS = 30_000;

export type ClientSocket = Pick<
  WebSocket,
  "readyState" | "send" | "close" | "addEventListener" | "removeEventListener"
>;

export function websocketUrl(): string {
  const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
  return `${protocol}//${window.location.host}/ws`;
}

export function connect(onMessage: (message: ServerMessage) => void): WebSocket {
  const socket = new WebSocket(websocketUrl());

  socket.addEventListener("message", (event) => {
    if (typeof event.data !== "string") {
      return;
    }
    const message = parseServerMessage(event.data);
    if (message) {
      onMessage(message);
    }
  });

  return socket;
}

export function send(socket: ClientSocket, message: ClientMessage): void {
  if (socket.readyState === WebSocket.OPEN) {
    socket.send(JSON.stringify(message));
  }
}

export function startPingInterval(socket: ClientSocket): () => void {
  let interval: ReturnType<typeof setInterval> | null = null;
  let stopped = false;

  function ping(): void {
    send(socket, { type: "ping" });
  }

  function begin(): void {
    if (stopped || interval !== null) {
      return;
    }
    ping();
    interval = setInterval(ping, PING_INTERVAL_MS);
  }

  function stop(): void {
    if (stopped) {
      return;
    }
    stopped = true;
    if (interval !== null) {
      clearInterval(interval);
      interval = null;
    }
    socket.removeEventListener("open", begin);
    socket.removeEventListener("close", stop);
    socket.removeEventListener("error", stop);
  }

  socket.addEventListener("open", begin);
  socket.addEventListener("close", stop);
  socket.addEventListener("error", stop);

  if (socket.readyState === WebSocket.OPEN) {
    begin();
  }

  return stop;
}
