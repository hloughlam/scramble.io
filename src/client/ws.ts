import {
  parseServerMessage,
  type ServerMessage,
} from "../shared/protocol.js";

export function websocketUrl(): string {
  const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
  return `${protocol}//${window.location.host}/ws`;
}

export function connect(onMessage: (message: ServerMessage) => void): WebSocket {
  const socket = new WebSocket(websocketUrl());

  socket.addEventListener("open", () => {
    socket.send(JSON.stringify({ type: "ping" }));
  });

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
