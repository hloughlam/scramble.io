import type { Server } from "node:http";
import { WebSocketServer, type WebSocket } from "ws";
import {
  parseClientMessage,
  type ServerMessage,
} from "../shared/protocol.js";

const sockets = new Set<WebSocket>();
let accepting = true;

function send(socket: WebSocket, message: ServerMessage): void {
  if (socket.readyState === socket.OPEN) {
    socket.send(JSON.stringify(message));
  }
}

export function attachWebSockets(server: Server): WebSocketServer {
  const wss = new WebSocketServer({ server, path: "/ws" });

  wss.on("connection", (socket) => {
    if (!accepting) {
      socket.close();
      return;
    }

    sockets.add(socket);
    send(socket, { type: "connected" });

    socket.on("message", (data) => {
      const message = parseClientMessage(String(data));
      if (message?.type === "ping") {
        send(socket, { type: "pong", serverNow: Date.now() });
      }
    });

    socket.on("close", () => {
      sockets.delete(socket);
    });
  });

  return wss;
}

export function broadcast(message: ServerMessage): void {
  for (const socket of sockets) {
    send(socket, message);
  }
}

export function stopAccepting(): void {
  accepting = false;
}

export function closeAll(): void {
  for (const socket of sockets) {
    socket.close();
  }
  sockets.clear();
}
