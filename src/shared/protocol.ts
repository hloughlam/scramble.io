import type { BoardSlot } from "./layout.js";

export type PlayerRole = "competitor" | "spectator";
export type RoomPhase = "lobby" | "playing" | "revealing" | "results";
export type RoundGuess = "unused" | "wrong" | "correct" | "forfeited";
export type RevealReason = "solved" | "skipped" | "exhausted";
export type ContentMode = "random" | "category";

export type CategoryView = {
  id: string;
  name: string;
};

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
  | "resume_failed"
  | "already_guessed"
  | "not_playing"
  | "skip_locked"
  | "guess_not_allowed"
  | "invalid_guess";

export type ClientMessage =
  | { type: "ping" }
  | { type: "create_room"; nickname: string }
  | { type: "join_room"; code: string; nickname: string }
  | { type: "resume"; token: string }
  | {
      type: "update_settings";
      roundCount: number;
      contentMode: ContentMode;
      categoryId: string | null;
    }
  | {
      type: "start_game";
      roundCount?: number;
      contentMode?: ContentMode;
      categoryId?: string | null;
    }
  | { type: "submit_guess"; text: string }
  | { type: "skip_round" };

export type PlayerView = {
  playerId: string;
  nickname: string;
  role: PlayerRole;
  isHost: boolean;
  connected: boolean;
  score: number;
  roundGuess: RoundGuess | null;
};

export type SwapView = {
  index: number;
  a: number;
  b: number;
};

export type RoomView = {
  code: string;
  phase: RoomPhase;
  hostPlayerId: string;
  roundCount: number;
  roundIndex: number;
  contentMode: ContentMode;
  categoryId: string | null;
  categories: CategoryView[];
  players: PlayerView[];
  motionStartedAt?: number;
  skipUnlockedAt?: number;
  revealEndsAt?: number;
  letters?: string[];
  homes?: number[];
  slots?: BoardSlot[];
  swapCount?: number;
  startedSwaps?: SwapView[];
  correctTiles?: number[];
  solvedAt?: number;
  answerDisplay?: string;
  winnerPlayerId?: string | null;
  revealReason?: RevealReason;
};

export type RoomSnapshot = {
  type: "room_snapshot";
  serverNow: number;
  you: {
    playerId: string;
    role: PlayerRole;
    canGuess: boolean;
  };
  room: RoomView;
};

export type SwapStarted = {
  type: "swap_started";
  index: number;
  a: number;
  b: number;
  serverNow: number;
};

export type ServerMessage =
  | { type: "connected" }
  | { type: "pong"; serverNow: number }
  | { type: "server_restarting" }
  | { type: "room_ended" }
  | { type: "session_granted"; playerId: string; token: string; code: string }
  | { type: "session_replaced" }
  | { type: "error"; code: ErrorCode; message: string }
  | SwapStarted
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
      return parseUpdateSettings(value);
    case "start_game":
      return parseStartGame(value);
    case "submit_guess":
      return typeof value.text === "string"
        ? { type: "submit_guess", text: value.text }
        : null;
    case "skip_round":
      return { type: "skip_round" };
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
    case "room_ended":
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
    case "swap_started":
      return parseSwapStarted(value);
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
  if (
    typeof value.you.playerId !== "string" ||
    !isPlayerRole(youRole) ||
    typeof value.you.canGuess !== "boolean"
  ) {
    return null;
  }
  const room = value.room;
  if (
    typeof room.code !== "string" ||
    !isRoomPhase(room.phase) ||
    typeof room.hostPlayerId !== "string" ||
    typeof room.roundCount !== "number" ||
    typeof room.roundIndex !== "number" ||
    !isContentMode(room.contentMode) ||
    !isCategoryId(room.categoryId) ||
    !Array.isArray(room.players)
  ) {
    return null;
  }
  const categories = parseCategoryViews(room.categories);
  if (!categories) {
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
  const view: RoomView = {
    code: room.code,
    phase: room.phase,
    hostPlayerId: room.hostPlayerId,
    roundCount: room.roundCount,
    roundIndex: room.roundIndex,
    contentMode: room.contentMode,
    categoryId: room.categoryId,
    categories,
    players,
  };
  if (room.motionStartedAt !== undefined) {
    if (typeof room.motionStartedAt !== "number") {
      return null;
    }
    view.motionStartedAt = room.motionStartedAt;
  }
  if (room.skipUnlockedAt !== undefined) {
    if (typeof room.skipUnlockedAt !== "number") {
      return null;
    }
    view.skipUnlockedAt = room.skipUnlockedAt;
  }
  if (room.revealEndsAt !== undefined) {
    if (typeof room.revealEndsAt !== "number") {
      return null;
    }
    view.revealEndsAt = room.revealEndsAt;
  }
  if (room.letters !== undefined) {
    if (!isStringArray(room.letters)) {
      return null;
    }
    view.letters = room.letters;
  }
  if (room.homes !== undefined) {
    if (!isNumberArray(room.homes)) {
      return null;
    }
    view.homes = room.homes;
  }
  if (room.swapCount !== undefined) {
    if (typeof room.swapCount !== "number") {
      return null;
    }
    view.swapCount = room.swapCount;
  }
  if (room.startedSwaps !== undefined) {
    const startedSwaps = parseSwapViews(room.startedSwaps);
    if (!startedSwaps) {
      return null;
    }
    view.startedSwaps = startedSwaps;
  }
  if (room.correctTiles !== undefined) {
    if (!isNumberArray(room.correctTiles)) {
      return null;
    }
    view.correctTiles = room.correctTiles;
  }
  if (room.slots !== undefined) {
    const slots = parseSlots(room.slots);
    if (!slots) {
      return null;
    }
    view.slots = slots;
  }
  if (room.solvedAt !== undefined) {
    if (typeof room.solvedAt !== "number") {
      return null;
    }
    view.solvedAt = room.solvedAt;
  }
  if (room.answerDisplay !== undefined) {
    if (typeof room.answerDisplay !== "string") {
      return null;
    }
    view.answerDisplay = room.answerDisplay;
  }
  if (room.winnerPlayerId !== undefined) {
    if (room.winnerPlayerId !== null && typeof room.winnerPlayerId !== "string") {
      return null;
    }
    view.winnerPlayerId = room.winnerPlayerId;
  }
  if (room.revealReason !== undefined) {
    if (!isRevealReason(room.revealReason)) {
      return null;
    }
    view.revealReason = room.revealReason;
  }
  return {
    type: "room_snapshot",
    serverNow: value.serverNow,
    you: {
      playerId: value.you.playerId,
      role: youRole,
      canGuess: value.you.canGuess,
    },
    room: view,
  };
}

function parseSettingsFields(value: Record<string, unknown>): {
  roundCount: number;
  contentMode: ContentMode;
  categoryId: string | null;
} | null {
  if (typeof value.roundCount !== "number" || !isContentMode(value.contentMode)) {
    return null;
  }
  if (!isCategoryId(value.categoryId)) {
    return null;
  }
  return {
    roundCount: value.roundCount,
    contentMode: value.contentMode,
    categoryId: value.categoryId,
  };
}

function parseUpdateSettings(value: Record<string, unknown>): ClientMessage | null {
  const settings = parseSettingsFields(value);
  if (!settings) {
    return null;
  }
  return { type: "update_settings", ...settings };
}

function parseStartGame(value: Record<string, unknown>): ClientMessage | null {
  const hasSettings =
    "roundCount" in value || "contentMode" in value || "categoryId" in value;
  if (!hasSettings) {
    return { type: "start_game" };
  }
  const settings = parseSettingsFields(value);
  if (!settings) {
    return null;
  }
  return { type: "start_game", ...settings };
}

function parseCategoryViews(value: unknown): CategoryView[] | null {
  if (!Array.isArray(value)) {
    return null;
  }
  const categories: CategoryView[] = [];
  for (const entry of value) {
    if (!isRecord(entry) || typeof entry.id !== "string" || typeof entry.name !== "string") {
      return null;
    }
    categories.push({ id: entry.id, name: entry.name });
  }
  return categories;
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
    typeof value.score !== "number" ||
    !isRoundGuess(value.roundGuess)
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
    roundGuess: value.roundGuess,
  };
}

function parseSwapStarted(value: Record<string, unknown>): SwapStarted | null {
  if (
    typeof value.index !== "number" ||
    typeof value.a !== "number" ||
    typeof value.b !== "number" ||
    typeof value.serverNow !== "number"
  ) {
    return null;
  }
  return {
    type: "swap_started",
    index: value.index,
    a: value.a,
    b: value.b,
    serverNow: value.serverNow,
  };
}

function parseSwapViews(value: unknown): SwapView[] | null {
  if (!Array.isArray(value)) {
    return null;
  }
  const swaps: SwapView[] = [];
  for (const entry of value) {
    if (
      !isRecord(entry) ||
      typeof entry.index !== "number" ||
      typeof entry.a !== "number" ||
      typeof entry.b !== "number"
    ) {
      return null;
    }
    swaps.push({ index: entry.index, a: entry.a, b: entry.b });
  }
  return swaps;
}

function parseSlots(value: unknown): BoardSlot[] | null {
  if (!Array.isArray(value)) {
    return null;
  }
  const slots: BoardSlot[] = [];
  for (const entry of value) {
    if (!isRecord(entry) || typeof entry.type !== "string") {
      return null;
    }
    if (entry.type === "letter") {
      slots.push({ type: "letter" });
      continue;
    }
    if (entry.type === "frozen" && typeof entry.char === "string") {
      slots.push({ type: "frozen", char: entry.char });
      continue;
    }
    return null;
  }
  return slots;
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((entry) => typeof entry === "string");
}

function isNumberArray(value: unknown): value is number[] {
  return Array.isArray(value) && value.every((entry) => typeof entry === "number");
}

function isPlayerRole(value: unknown): value is PlayerRole {
  return value === "competitor" || value === "spectator";
}

function isRoomPhase(value: unknown): value is RoomPhase {
  return (
    value === "lobby" ||
    value === "playing" ||
    value === "revealing" ||
    value === "results"
  );
}

function isRoundGuess(value: unknown): value is RoundGuess | null {
  return (
    value === null ||
    value === "unused" ||
    value === "wrong" ||
    value === "correct" ||
    value === "forfeited"
  );
}

function isRevealReason(value: unknown): value is RevealReason {
  return value === "solved" || value === "skipped" || value === "exhausted";
}

function isContentMode(value: unknown): value is ContentMode {
  return value === "random" || value === "category";
}

function isCategoryId(value: unknown): value is string | null {
  return value === null || typeof value === "string";
}
