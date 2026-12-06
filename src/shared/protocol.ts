export type PlayerRole = "competitor" | "spectator";
export type RoomPhase = "lobby" | "playing";

export type ErrorCode =
  | "invalid_nickname"
  | "nickname_taken"
  | "room_not_found"
  | "room_full"
  | "spectators_full"
  | "already_in_room"
  | "not_in_room"
  | "not_host"
  | "invalid_settings"
  | "too_few_players"
  | "already_started"
  | "resume_failed";

export type ClientMessage =
  | { type: "ping" }
  | { type: "create_room"; nickname: string }
  | { type: "join_room"; code: string; nickname: string }
  | { type: "resume"; token: string }
  | { type: "update_settings"; roundCount: number }
  | { type: "start_game" };

export type PlayerView = {
  playerId: string;
  nickname: string;
  role: PlayerRole;
  isHost: boolean;
  connected: boolean;
  score: number;
};

export type RoomView = {
  code: string;
  phase: RoomPhase;
  hostPlayerId: string;
  roundCount: number;
  players: PlayerView[];
};

export type RoomSnapshot = {
  type: "room_snapshot";
  serverNow: number;
  you: {
    playerId: string;
    role: PlayerRole;
  };
  room: RoomView;
};

export type ServerMessage =
  | { type: "connected" }
  | { type: "pong"; serverNow: number }
  | { type: "server_restarting" }
  | { type: "session_granted"; playerId: string; token: string; code: string }
  | { type: "session_replaced" }
  | { type: "error"; code: ErrorCode; message: string }
  | RoomSnapshot;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

export function parseClientMessage(raw: string): ClientMessage | null {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(value) || typeof value.type !== "string") {
    return null;
  }
  switch (value.type) {
    case "ping":
      return { type: "ping" };
    case "create_room":
      return typeof value.nickname === "string"
        ? { type: "create_room", nickname: value.nickname }
        : null;
    case "join_room":
      return typeof value.code === "string" && typeof value.nickname === "string"
        ? { type: "join_room", code: value.code, nickname: value.nickname }
        : null;
    case "resume":
      return typeof value.token === "string"
        ? { type: "resume", token: value.token }
        : null;
    case "update_settings":
      return typeof value.roundCount === "number"
        ? { type: "update_settings", roundCount: value.roundCount }
        : null;
    case "start_game":
      return { type: "start_game" };
    default:
      return null;
  }
}

export function parseServerMessage(raw: string): ServerMessage | null {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(value) || typeof value.type !== "string") {
    return null;
  }
  switch (value.type) {
    case "connected":
    case "server_restarting":
    case "session_replaced":
      return { type: value.type };
    case "pong":
      return typeof value.serverNow === "number"
        ? { type: "pong", serverNow: value.serverNow }
        : null;
    case "session_granted":
      return typeof value.playerId === "string" &&
        typeof value.token === "string" &&
        typeof value.code === "string"
        ? {
            type: "session_granted",
            playerId: value.playerId,
            token: value.token,
            code: value.code,
          }
        : null;
    case "error":
      return typeof value.code === "string" && typeof value.message === "string"
        ? { type: "error", code: value.code as ErrorCode, message: value.message }
        : null;
    case "room_snapshot":
      return parseRoomSnapshot(value);
    default:
      return null;
  }
}

function parseRoomSnapshot(value: Record<string, unknown>): RoomSnapshot | null {
  if (typeof value.serverNow !== "number" || !isRecord(value.you) || !isRecord(value.room)) {
    return null;
  }
  const youRole = value.you.role;
  if (typeof value.you.playerId !== "string" || !isPlayerRole(youRole)) {
    return null;
  }
  const room = value.room;
  if (
    typeof room.code !== "string" ||
    !isRoomPhase(room.phase) ||
    typeof room.hostPlayerId !== "string" ||
    typeof room.roundCount !== "number" ||
    !Array.isArray(room.players)
  ) {
    return null;
  }
  const players: PlayerView[] = [];
  for (const entry of room.players) {
    const player = parsePlayerView(entry);
    if (!player) {
      return null;
    }
    players.push(player);
  }
  return {
    type: "room_snapshot",
    serverNow: value.serverNow,
    you: { playerId: value.you.playerId, role: youRole },
    room: {
      code: room.code,
      phase: room.phase,
      hostPlayerId: room.hostPlayerId,
      roundCount: room.roundCount,
      players,
    },
  };
}

function parsePlayerView(value: unknown): PlayerView | null {
  if (!isRecord(value)) {
    return null;
  }
  if (
    typeof value.playerId !== "string" ||
    typeof value.nickname !== "string" ||
    !isPlayerRole(value.role) ||
    typeof value.isHost !== "boolean" ||
    typeof value.connected !== "boolean" ||
    typeof value.score !== "number"
  ) {
    return null;
  }
  return {
    playerId: value.playerId,
    nickname: value.nickname,
    role: value.role,
    isHost: value.isHost,
    connected: value.connected,
    score: value.score,
  };
}

function isPlayerRole(value: unknown): value is PlayerRole {
  return value === "competitor" || value === "spectator";
}

function isRoomPhase(value: unknown): value is RoomPhase {
  return value === "lobby" || value === "playing";
}
