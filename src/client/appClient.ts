import type { ContentMode, RoomSnapshot, ServerMessage } from "../shared/protocol.js";
import {
  autoResumeToken,
  createSocketController,
  shouldReconnect,
  terminalStopReason,
} from "./reconnect.js";
import type { ClientSocket } from "./ws.js";

export type SocketStatus =
  | "connecting"
  | "open"
  | "replaced"
  | "ended"
  | "closed"
  | "resume_failed";

export const RESUME_FAILED_TITLE = "Couldn't rejoin";
export const RESUME_FAILED_BODY =
  "You couldn't rejoin because the game ended or your spot expired.";
export const BACK_TO_HOME_LABEL = "Back to home";

export type AppClientHandlers = {
  setError: (value: string | null) => void;
  setSnapshot: (value: RoomSnapshot | null) => void;
  setRoundCount: (value: number) => void;
  setContentMode: (value: ContentMode) => void;
  setCategoryId: (value: string) => void;
  setStatus: (value: SocketStatus) => void;
  setCode: (value: string) => void;
  codeRef: { current: string };
  snapshotRef: { current: RoomSnapshot | null };
  settingsSeedRef: { current: string | null };
};

export type AppClient = {
  start: () => void;
  stop: () => void;
  goHome: () => void;
  createRoom: (nickname: string) => void;
  joinRoom: (code: string, nickname: string) => void;
  getSocket: () => ClientSocket | null;
};

export function createAppClient(options: {
  connect: (onMessage: (message: ServerMessage) => void) => ClientSocket;
  startPingInterval: (socket: ClientSocket, onTimeout?: () => void) => () => void;
  loadSession: (code: string) => { token: string } | null;
  saveSession: (session: { token: string; playerId: string; code: string }) => void;
  clearSession: (code: string) => void;
  reconnectDelayMs?: (attempt: number) => number;
  handlers: AppClientHandlers;
}): AppClient {
  const haltRef = { current: null as string | null };
  const autoResumeRef = { current: false };
  const activeRoomRef = { current: null as string | null };
  const socketRef = { current: null as ClientSocket | null };
  let liveSocket: ClientSocket | null = null;
  let status: SocketStatus = "connecting";

  function setStatus(next: SocketStatus): void {
    status = next;
    options.handlers.setStatus(next);
  }

  const controller = createSocketController({
    connect: () => {
      const socket = options.connect((message) => {
        if (socket !== liveSocket) {
          return;
        }
        applyMessage(message, {
          ...options.handlers,
          setStatus,
          haltRef,
          autoResumeRef,
          activeRoomRef,
          stopController: () => controller.stop(),
          saveSession: options.saveSession,
          clearSession: options.clearSession,
        });
      });
      liveSocket = socket;
      return socket;
    },
    startPingInterval: options.startPingInterval,
    reconnectDelayMs: options.reconnectDelayMs,
    shouldReconnect: () => shouldReconnect(haltRef.current),
    onConnecting: () => {
      if (
        status === "replaced" ||
        status === "ended" ||
        status === "closed" ||
        status === "resume_failed"
      ) {
        return;
      }
      setStatus("connecting");
    },
    onOpen: (socket) => {
      socketRef.current = socket;
      setStatus("open");
      const token = autoResumeToken(activeRoomRef.current, options.loadSession);
      if (token) {
        autoResumeRef.current = true;
        sendJson(socket, { type: "resume", token });
      }
    },
  });

  return {
    start: () => controller.start(),
    stop: () => controller.stop(),
    goHome: () => {
      haltRef.current = null;
      autoResumeRef.current = false;
      activeRoomRef.current = null;
      options.handlers.codeRef.current = "";
      options.handlers.snapshotRef.current = null;
      options.handlers.settingsSeedRef.current = null;
      options.handlers.setSnapshot(null);
      options.handlers.setError(null);
      options.handlers.setCode("");
      socketRef.current = null;
      setStatus("connecting");
      controller.restart();
    },
    createRoom: (nickname: string) => {
      const current = socketRef.current;
      if (!current) {
        return;
      }
      options.handlers.setError(null);
      sendJson(current, { type: "create_room", nickname });
    },
    joinRoom: (code: string, nickname: string) => {
      const current = socketRef.current;
      if (!current) {
        return;
      }
      options.handlers.setError(null);
      const stored = options.loadSession(code);
      if (stored) {
        autoResumeRef.current = false;
        sendJson(current, { type: "resume", token: stored.token });
        return;
      }
      sendJson(current, { type: "join_room", code, nickname });
    },
    getSocket: () => socketRef.current,
  };
}

function sendJson(socket: ClientSocket, message: object): void {
  if (socket.readyState === WebSocket.OPEN) {
    socket.send(JSON.stringify(message));
  }
}

export function applyMessage(
  message: ServerMessage,
  handlers: AppClientHandlers & {
    haltRef: { current: string | null };
    autoResumeRef: { current: boolean };
    activeRoomRef: { current: string | null };
    stopController: () => void;
    saveSession: (session: { token: string; playerId: string; code: string }) => void;
    clearSession: (code: string) => void;
  },
): void {
  const stopReason = terminalStopReason(message, handlers.autoResumeRef.current);
  switch (message.type) {
    case "error":
      handlers.setError(message.message);
      if (message.code === "resume_failed" && handlers.codeRef.current.trim()) {
        handlers.clearSession(handlers.codeRef.current);
        if (stopReason === "resume_failed") {
          handlers.haltRef.current = "resume_failed";
          handlers.activeRoomRef.current = null;
          handlers.setStatus("resume_failed");
          handlers.stopController();
        }
      }
      handlers.autoResumeRef.current = false;
      break;
    case "session_granted":
      handlers.saveSession({
        token: message.token,
        playerId: message.playerId,
        code: message.code,
      });
      handlers.activeRoomRef.current = message.code;
      handlers.setCode(message.code);
      handlers.setError(null);
      handlers.autoResumeRef.current = false;
      break;
    case "swap_started": {
      const current = handlers.snapshotRef.current;
      if (!current) {
        break;
      }
      const started = [...(current.room.startedSwaps ?? [])];
      if (!started.some((swap) => swap.index === message.index)) {
        started.push({ index: message.index, a: message.a, b: message.b });
        started.sort((left, right) => left.index - right.index);
      }
      const next: RoomSnapshot = {
        ...current,
        serverNow: message.serverNow,
        room: { ...current.room, startedSwaps: started },
      };
      handlers.snapshotRef.current = next;
      handlers.setSnapshot(next);
      break;
    }
    case "room_snapshot": {
      handlers.activeRoomRef.current = message.room.code;
      handlers.snapshotRef.current = message;
      handlers.setSnapshot(message);
      const youAreHost = message.room.players.some(
        (player) => player.playerId === message.you.playerId && player.isHost,
      );
      const seedKey = `${message.room.code}:${message.you.playerId}`;
      const keepLocalLobbyForm =
        message.room.phase === "lobby" &&
        youAreHost &&
        handlers.settingsSeedRef.current === seedKey;
      if (!keepLocalLobbyForm) {
        handlers.setRoundCount(message.room.roundCount);
        handlers.setContentMode(message.room.contentMode);
        handlers.setCategoryId(message.room.categoryId ?? "");
        if (message.room.phase === "lobby" && youAreHost) {
          handlers.settingsSeedRef.current = seedKey;
        }
      }
      handlers.setError(null);
      handlers.autoResumeRef.current = false;
      break;
    }
    case "session_replaced":
      handlers.haltRef.current = "replaced";
      handlers.setStatus("replaced");
      handlers.stopController();
      break;
    case "server_restarting":
      break;
    case "room_ended":
      if (handlers.codeRef.current.trim()) {
        handlers.clearSession(handlers.codeRef.current);
      }
      handlers.activeRoomRef.current = null;
      handlers.haltRef.current = "ended";
      handlers.setStatus("ended");
      handlers.stopController();
      break;
    default:
      break;
  }
}
