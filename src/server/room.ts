import {
  DEFAULT_ROUNDS,
  DISCONNECT_GRACE_MS,
  MAX_COMPETITORS,
  MAX_ROUNDS,
  MAX_SPECTATORS,
  MIN_COMPETITORS,
  MIN_ROUNDS,
} from "../shared/constants.js";
import { parseNickname } from "../shared/normalize.js";
import type {
  ErrorCode,
  PlayerRole,
  RoomPhase,
  RoomSnapshot,
  ServerMessage,
} from "../shared/protocol.js";
import type { Clock } from "./clock.js";

export type RoomPlayer = {
  id: string;
  nickname: string;
  nicknameKey: string;
  role: PlayerRole;
  connected: boolean;
  disconnectedAt: number | null;
  joinedAt: number;
  score: number;
};

export type RoomError = {
  ok: false;
  code: ErrorCode;
  message: string;
};

export type RoomOk<T> = {
  ok: true;
  value: T;
};

export type RoomResult<T> = RoomOk<T> | RoomError;

type RoomHooks = {
  clock: Clock;
  emitTo: (playerId: string, message: ServerMessage) => void;
  onExpire: () => void;
  onPlayerRemoved: (playerId: string) => void;
};

function fail(code: ErrorCode, message: string): RoomError {
  return { ok: false, code, message };
}

/**
 * Synchronous room actor. Mutations run to completion on the Node event
 * loop, so WebSocket handlers and grace timers cannot interleave inside a
 * method. An explicit FIFO queue is unnecessary until a mutation awaits.
 */
export class Room {
  readonly id: string;
  readonly code: string;
  private phase: RoomPhase = "lobby";
  private hostPlayerId: string;
  private roundCount = DEFAULT_ROUNDS;
  private expired = false;
  private readonly players = new Map<string, RoomPlayer>();
  private readonly graceCancels = new Map<string, () => void>();
  private readonly clock: Clock;
  private readonly emitTo: RoomHooks["emitTo"];
  private readonly onExpire: RoomHooks["onExpire"];
  private readonly onPlayerRemoved: RoomHooks["onPlayerRemoved"];

  constructor(
    id: string,
    code: string,
    host: RoomPlayer,
    hooks: RoomHooks,
  ) {
    this.id = id;
    this.code = code;
    this.hostPlayerId = host.id;
    this.clock = hooks.clock;
    this.emitTo = hooks.emitTo;
    this.onExpire = hooks.onExpire;
    this.onPlayerRemoved = hooks.onPlayerRemoved;
    this.players.set(host.id, host);
  }

  getPhase(): RoomPhase {
    return this.phase;
  }

  getHostPlayerId(): string {
    return this.hostPlayerId;
  }

  getPlayer(playerId: string): RoomPlayer | undefined {
    return this.players.get(playerId);
  }

  join(playerId: string, nickname: string): RoomResult<RoomPlayer> {
    if (this.expired) {
      return fail("room_not_found", "This room no longer exists.");
    }
    const parsed = parseNickname(nickname);
    if (!parsed) {
      return fail("invalid_nickname", "Enter a nickname between 1 and 32 characters.");
    }
    if (this.nicknameTaken(parsed.key)) {
      return fail("nickname_taken", "That nickname is already in this room.");
    }

    if (this.phase === "lobby") {
      if (this.competitors().length >= MAX_COMPETITORS) {
        return fail("room_full", "This room already has 8 competitors.");
      }
      const player = this.addPlayer(playerId, parsed.display, parsed.key, "competitor");
      this.publish();
      return { ok: true, value: player };
    }

    if (this.spectators().length >= MAX_SPECTATORS) {
      return fail("spectators_full", "This room already has 8 spectators.");
    }
    const player = this.addPlayer(playerId, parsed.display, parsed.key, "spectator");
    this.publish();
    return { ok: true, value: player };
  }

  updateSettings(playerId: string, roundCount: number): RoomResult<void> {
    const auth = this.requireHost(playerId);
    if (!auth.ok) {
      return auth;
    }
    if (this.phase !== "lobby") {
      return fail("already_started", "Round count is locked after the game starts.");
    }
    if (
      !Number.isInteger(roundCount) ||
      roundCount < MIN_ROUNDS ||
      roundCount > MAX_ROUNDS
    ) {
      return fail("invalid_settings", "Round count must be an integer from 1 to 20.");
    }
    this.roundCount = roundCount;
    this.publish();
    return { ok: true, value: undefined };
  }

  startGame(playerId: string): RoomResult<void> {
    const auth = this.requireHost(playerId);
    if (!auth.ok) {
      return auth;
    }
    if (this.phase !== "lobby") {
      return fail("already_started", "The game has already started.");
    }
    const connected = this.competitors().filter((player) => player.connected).length;
    if (connected < MIN_COMPETITORS) {
      return fail("too_few_players", "At least 2 connected competitors are needed to start.");
    }
    if (connected > MAX_COMPETITORS) {
      return fail("room_full", "This room already has 8 competitors.");
    }
    this.phase = "playing";
    this.publish();
    return { ok: true, value: undefined };
  }

  onDisconnect(playerId: string): void {
    const player = this.players.get(playerId);
    if (!player || this.expired || !player.connected) {
      return;
    }
    player.connected = false;
    player.disconnectedAt = this.clock.now();
    this.scheduleGrace(player.id);
    this.publish();
  }

  onReconnect(playerId: string): RoomResult<RoomPlayer> {
    const player = this.players.get(playerId);
    if (!player || this.expired) {
      return fail("resume_failed", "This session is no longer in the room.");
    }
    // Judge the 45s deadline from disconnectedAt so a late resume cannot
    // succeed merely because the timer callback has not run yet.
    if (this.shouldDropDisconnectedPlayer(player)) {
      this.onGraceExpired(player.id);
      return fail("resume_failed", "This session is no longer in the room.");
    }
    this.cancelGrace(player.id);
    player.connected = true;
    player.disconnectedAt = null;
    this.publish();
    return { ok: true, value: player };
  }

  snapshotFor(playerId: string): RoomSnapshot | null {
    const you = this.players.get(playerId);
    if (!you) {
      return null;
    }
    return {
      type: "room_snapshot",
      serverNow: this.clock.now(),
      you: {
        playerId: you.id,
        role: you.role,
      },
      room: {
        code: this.code,
        phase: this.phase,
        hostPlayerId: this.hostPlayerId,
        roundCount: this.roundCount,
        players: [...this.players.values()].map((player) => ({
          playerId: player.id,
          nickname: player.nickname,
          role: player.role,
          isHost: player.id === this.hostPlayerId,
          connected: player.connected,
          score: player.score,
        })),
      },
    };
  }

  sendSnapshot(playerId: string): void {
    const snapshot = this.snapshotFor(playerId);
    if (snapshot) {
      this.emitTo(playerId, snapshot);
    }
  }

  private addPlayer(
    id: string,
    nickname: string,
    nicknameKey: string,
    role: PlayerRole,
  ): RoomPlayer {
    const player: RoomPlayer = {
      id,
      nickname,
      nicknameKey,
      role,
      connected: true,
      disconnectedAt: null,
      joinedAt: this.clock.now(),
      score: 0,
    };
    this.players.set(id, player);
    return player;
  }

  private requireHost(playerId: string): RoomResult<RoomPlayer> {
    const player = this.players.get(playerId);
    if (!player) {
      return fail("not_in_room", "Join a room first.");
    }
    if (player.id !== this.hostPlayerId) {
      return fail("not_host", "Only the host can do that.");
    }
    return { ok: true, value: player };
  }

  private nicknameTaken(key: string): boolean {
    for (const player of this.players.values()) {
      if (player.nicknameKey === key) {
        return true;
      }
    }
    return false;
  }

  private competitors(): RoomPlayer[] {
    return [...this.players.values()].filter((player) => player.role === "competitor");
  }

  private spectators(): RoomPlayer[] {
    return [...this.players.values()].filter((player) => player.role === "spectator");
  }

  private connectedCompetitors(): RoomPlayer[] {
    return this.competitors().filter((player) => player.connected);
  }

  private graceDeadlineReached(player: RoomPlayer): boolean {
    return (
      player.disconnectedAt !== null &&
      this.clock.now() - player.disconnectedAt >= DISCONNECT_GRACE_MS
    );
  }

  private shouldDropDisconnectedPlayer(player: RoomPlayer): boolean {
    if (player.connected || !this.graceDeadlineReached(player)) {
      return false;
    }
    return this.phase === "lobby" || player.role === "spectator";
  }

  private scheduleGrace(playerId: string): void {
    this.cancelGrace(playerId);
    const cancel = this.clock.setTimeout(() => {
      this.graceCancels.delete(playerId);
      this.onGraceExpired(playerId);
    }, DISCONNECT_GRACE_MS);
    this.graceCancels.set(playerId, cancel);
  }

  private cancelGrace(playerId: string): void {
    const cancel = this.graceCancels.get(playerId);
    if (cancel) {
      cancel();
      this.graceCancels.delete(playerId);
    }
  }

  private onGraceExpired(playerId: string): void {
    const player = this.players.get(playerId);
    if (!player || player.connected || this.expired) {
      return;
    }

    if (this.phase === "lobby") {
      this.removeLobbyPlayer(player);
      return;
    }

    if (player.role === "spectator") {
      this.removeSpectator(player);
      return;
    }

    if (player.id === this.hostPlayerId) {
      this.transferHost();
    }
    if (this.connectedCompetitors().length === 0) {
      this.expire();
      return;
    }
    this.publish();
  }

  private removeSpectator(player: RoomPlayer): void {
    this.players.delete(player.id);
    this.cancelGrace(player.id);
    this.onPlayerRemoved(player.id);
    this.publish();
  }

  private removeLobbyPlayer(player: RoomPlayer): void {
    const wasHost = player.id === this.hostPlayerId;
    this.players.delete(player.id);
    this.cancelGrace(player.id);
    this.onPlayerRemoved(player.id);
    if (wasHost) {
      this.transferHost();
    }
    if (this.connectedCompetitors().length === 0) {
      this.expire();
      return;
    }
    this.publish();
  }

  private transferHost(): void {
    const next = this.connectedCompetitors().sort((a, b) => a.joinedAt - b.joinedAt)[0];
    if (next) {
      this.hostPlayerId = next.id;
    }
  }

  private expire(): void {
    if (this.expired) {
      return;
    }
    this.expired = true;
    for (const playerId of [...this.graceCancels.keys()]) {
      this.cancelGrace(playerId);
    }
    this.onExpire();
  }

  private publish(): void {
    if (this.expired) {
      return;
    }
    for (const player of this.players.values()) {
      this.sendSnapshot(player.id);
    }
  }
}

export function createHostPlayer(id: string, nickname: string, joinedAt: number): RoomResult<RoomPlayer> {
  const parsed = parseNickname(nickname);
  if (!parsed) {
    return fail("invalid_nickname", "Enter a nickname between 1 and 32 characters.");
  }
  return {
    ok: true,
    value: {
      id,
      nickname: parsed.display,
      nicknameKey: parsed.key,
      role: "competitor",
      connected: true,
      disconnectedAt: null,
      joinedAt,
      score: 0,
    },
  };
}
