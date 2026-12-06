import { createAdaptorServer } from "@hono/node-server";
import type { Server } from "node:http";
import type { ServerMessage } from "../shared/protocol.js";
import type { Clock } from "./clock.js";
import { systemClock } from "./clock.js";
import type { Prompt } from "./content.js";
import { createApp } from "./http.js";
import { RoomRegistry } from "./rooms.js";
import { SessionStore } from "./sessions.js";
import { createSocketHub } from "./ws.js";

export type Runtime = {
  rooms: RoomRegistry;
  sessions: SessionStore;
  attach: (server: Server) => void;
  broadcast: (message: ServerMessage) => void;
  stopAccepting: () => void;
  closeAll: () => void;
};

export function createRuntime(
  clock: Clock = systemClock,
  nextPrompt?: (usedIds: readonly string[]) => Prompt,
): Runtime {
  const sessions = new SessionStore();
  const hub = createSocketHub();
  const rooms = new RoomRegistry({
    clock,
    sessions,
    emitTo: (playerId, message) => {
      hub.sendTo(playerId, message);
    },
    nextPrompt,
  });
  hub.bindRooms(rooms);

  return {
    rooms,
    sessions,
    attach: (server) => {
      hub.attach(server);
    },
    broadcast: (message) => {
      hub.broadcast(message);
    },
    stopAccepting: () => {
      hub.stopAccepting();
    },
    closeAll: () => {
      hub.closeAll();
    },
  };
}

export function listen(
  runtime: Runtime,
  port: number,
  host: string,
): Server {
  const server = createAdaptorServer({ fetch: createApp().fetch }) as Server;
  runtime.attach(server);
  server.listen(port, host);
  return server;
}
