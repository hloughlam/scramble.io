import type { Server } from "node:http";
import { WebSocketServer, type WebSocket } from "ws";
import {
  parseClientMessage,
  type ServerMessage,
} from "../shared/protocol.js";
import type { RoomRegistry } from "./rooms.js";

export function createSocketHub() {
  const allSockets = new Set<WebSocket>();
  const socketsByPlayer = new Map<string, WebSocket>();
  const playerBySocket = new Map<WebSocket, string>();
  let accepting = true;
  let rooms: RoomRegistry | undefined;

  function send(socket: WebSocket, message: ServerMessage): void {
    if (socket.readyState === socket.OPEN) {
      socket.send(JSON.stringify(message));
    }
  }

  function sendTo(playerId: string, message: ServerMessage): void {
    const socket = socketsByPlayer.get(playerId);
    if (socket) {
      send(socket, message);
    }
  }

  function bind(socket: WebSocket, playerId: string): void {
    const previous = socketsByPlayer.get(playerId);
    socketsByPlayer.set(playerId, socket);
    playerBySocket.set(socket, playerId);
    if (previous && previous !== socket) {
      send(previous, { type: "session_replaced" });
      playerBySocket.delete(previous);
      previous.close();
    }
  }

  function handleMessage(socket: WebSocket, raw: string): void {
    const message = parseClientMessage(raw);
    if (!message || !rooms) {
      return;
    }
    if (message.type === "ping") {
      send(socket, { type: "pong", serverNow: Date.now() });
      return;
    }
    if (!accepting) {
      send(socket, { type: "server_restarting" });
      return;
    }

    const boundId = playerBySocket.get(socket);

    if (boundId) {
      if (
        message.type === "create_room" ||
        message.type === "join_room" ||
        message.type === "resume"
      ) {
        send(socket, {
          type: "error",
          code: "already_in_room",
          message: "This connection is already in a room.",
        });
        return;
      }
      const room = rooms.getByPlayer(boundId);
      if (!room) {
        send(socket, {
          type: "error",
          code: "not_in_room",
          message: "Join a room first.",
        });
        return;
      }
      if (message.type === "update_settings") {
        const result = room.updateSettings(boundId, {
          roundCount: message.roundCount,
          contentMode: message.contentMode,
          categoryId: message.categoryId,
        });
        if (!result.ok) {
          send(socket, { type: "error", code: result.code, message: result.message });
        }
        return;
      }
      if (message.type === "start_game") {
        const settings =
          message.roundCount !== undefined &&
          message.contentMode !== undefined &&
          "categoryId" in message
            ? {
                roundCount: message.roundCount,
                contentMode: message.contentMode,
                categoryId: message.categoryId,
              }
            : undefined;
        const result = room.startGame(boundId, settings);
        if (!result.ok) {
          send(socket, { type: "error", code: result.code, message: result.message });
        }
        return;
      }
      if (message.type === "submit_guess") {
        const result = room.submitGuess(boundId, message.text);
        if (!result.ok) {
          send(socket, { type: "error", code: result.code, message: result.message });
        }
        return;
      }
      if (message.type === "skip_round") {
        const result = room.skipRound(boundId);
        if (!result.ok) {
          send(socket, { type: "error", code: result.code, message: result.message });
        }
      }
      return;
    }

    if (message.type === "resume") {
      const result = rooms.resume(message.token);
      if (!result.ok) {
        send(socket, { type: "error", code: result.code, message: result.message });
        return;
      }
      bind(socket, result.value.playerId);
      result.value.room.sendSnapshot(result.value.playerId);
      return;
    }

    if (message.type === "create_room") {
      const result = rooms.create(message.nickname);
      if (!result.ok) {
        send(socket, { type: "error", code: result.code, message: result.message });
        return;
      }
      bind(socket, result.value.playerId);
      send(socket, {
        type: "session_granted",
        playerId: result.value.playerId,
        token: result.value.token,
        code: result.value.code,
      });
      result.value.room.sendSnapshot(result.value.playerId);
      return;
    }

    if (message.type === "join_room") {
      const result = rooms.join(message.code, message.nickname);
      if (!result.ok) {
        send(socket, { type: "error", code: result.code, message: result.message });
        return;
      }
      bind(socket, result.value.playerId);
      send(socket, {
        type: "session_granted",
        playerId: result.value.playerId,
        token: result.value.token,
        code: result.value.code,
      });
      result.value.room.sendSnapshot(result.value.playerId);
      return;
    }
  }

  return {
    sendTo,
    bindRooms(nextRooms: RoomRegistry) {
      rooms = nextRooms;
    },
    attach(server: Server) {
      const wss = new WebSocketServer({
        server,
        path: "/ws",
        maxPayload: 4096,
      });
      wss.on("connection", (socket) => {
        if (!accepting) {
          socket.close();
          return;
        }
        allSockets.add(socket);
        send(socket, { type: "connected" });

        socket.on("error", (error: Error) => {
          const code =
            "code" in error && typeof error.code === "string"
              ? error.code
              : "unknown";
          console.error(`ws error ${code}`);
        });

        socket.on("message", (data) => {
          handleMessage(socket, String(data));
        });

        socket.on("close", () => {
          allSockets.delete(socket);
          const playerId = playerBySocket.get(socket);
          playerBySocket.delete(socket);
          if (playerId && socketsByPlayer.get(playerId) === socket) {
            socketsByPlayer.delete(playerId);
            rooms?.disconnect(playerId);
          }
        });
      });
      return wss;
    },
    broadcast(message: ServerMessage) {
      for (const socket of allSockets) {
        send(socket, message);
      }
    },
    stopAccepting() {
      accepting = false;
    },
    closeAll() {
      for (const socket of allSockets) {
        socket.close();
      }
      allSockets.clear();
      socketsByPlayer.clear();
      playerBySocket.clear();
    },
  };
}
