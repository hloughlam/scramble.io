import {
  DEFAULT_ROUNDS,
  DISCONNECT_GRACE_MS,
  IDLE_ROOM_MS,
  MAX_COMPETITORS,
  MAX_GUESS_LENGTH,
  MAX_ROUNDS,
  MAX_SPECTATORS,
  MIN_COMPETITORS,
  MIN_ROUNDS,
  MOTION_MS,
  REVEAL_MS,
} from "../shared/constants.js";
import {
  assignHomes,
  layoutAnswer,
  scrambleRound,
  type BoardSlot,
} from "../shared/layout.js";
import { disjointPairs, shuffleSwaps, swapPeriodMs, type Swap } from "../shared/swaps.js";
import { normalizeAnswer, parseNickname } from "../shared/normalize.js";
import type {
  ContentMode,
  ErrorCode,
  PlayerRole,
  RevealReason,
  RoomPhase,
  RoomSnapshot,
  RoomView,
  RoundGuess,
  ServerMessage,
} from "../shared/protocol.js";
import type { Clock } from "./clock.js";
import type { Catalog, Prompt } from "./content.js";
import {
  enabledPromptPool,
  listPlayableCategories,
  validateContentSettings,
} from "./content.js";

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

export type RoomSettings = {
  roundCount: number;
  contentMode?: ContentMode;
  categoryId?: string | null;
};

type RoomHooks = {
  clock: Clock;
  emitTo: (playerId: string, message: ServerMessage) => void;
  onExpire: () => void;
  onPlayerRemoved: (playerId: string) => void;
  catalog: Catalog;
  nextPrompt: (
    usedIds: readonly string[],
    mode: ContentMode,
    categoryId: string | null,
  ) => Prompt;
  shuffleLetters?: (letters: string[]) => string[];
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
  private contentMode: ContentMode = "random";
  private categoryId: string | null = null;
  private currentRound = 0;
  private expired = false;
  private motionStartedAt: number | null = null;
  private revealStartedAt: number | null = null;
  private solvedAt: number | null = null;
  private answerDisplay: string | null = null;
  private letters: string[] = [];
  private homes: number[] = [];
  private slots: BoardSlot[] = [];
  private swaps: Swap[] = [];
  private startedSwapCount = 0;
  private readonly swapCancels: (() => void)[] = [];
  private usedPromptIds: string[] = [];
  private winnerPlayerId: string | null = null;
  private revealReason: RevealReason | null = null;
  private cancelReveal: (() => void) | null = null;
  private cancelIdle: (() => void) | null = null;
  private readonly roundGuesses = new Map<string, RoundGuess>();
  private readonly players = new Map<string, RoomPlayer>();
  private readonly graceCancels = new Map<string, () => void>();
  private readonly clock: Clock;
  private readonly emitTo: RoomHooks["emitTo"];
  private readonly onExpire: RoomHooks["onExpire"];
  private readonly onPlayerRemoved: RoomHooks["onPlayerRemoved"];
  private readonly catalog: Catalog;
  private readonly nextPrompt: RoomHooks["nextPrompt"];
  private readonly shuffleLetters: ((letters: string[]) => string[]) | null;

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
    this.catalog = hooks.catalog;
    this.nextPrompt = hooks.nextPrompt;
    this.shuffleLetters = hooks.shuffleLetters ?? null;
    this.players.set(host.id, host);
    this.touch();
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
      this.touch();
      this.publish();
      return { ok: true, value: player };
    }

    if (this.spectators().length >= MAX_SPECTATORS) {
      return fail("spectators_full", "This room already has 8 spectators.");
    }
    const player = this.addPlayer(playerId, parsed.display, parsed.key, "spectator");
    this.touch();
    this.publish();
    return { ok: true, value: player };
  }

  updateSettings(playerId: string, settings: RoomSettings): RoomResult<void> {
    const auth = this.requireHost(playerId);
    if (!auth.ok) {
      return auth;
    }
    const applied = this.applyLobbySettings(settings);
    if (!applied.ok) {
      return applied;
    }
    this.touch();
    this.publish();
    return { ok: true, value: undefined };
  }

  startGame(playerId: string, settings?: RoomSettings): RoomResult<void> {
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
    if (settings) {
      const applied = this.applyLobbySettings(settings);
      if (!applied.ok) {
        return applied;
      }
    } else {
      const contentError = validateContentSettings(
        this.catalog,
        this.contentMode,
        this.categoryId,
      );
      if (contentError) {
        return fail("invalid_settings", contentError);
      }
    }
    this.startRound();
    return { ok: true, value: undefined };
  }

  submitGuess(playerId: string, text: string): RoomResult<void> {
    const player = this.players.get(playerId);
    if (!player) {
      return fail("not_in_room", "Join a room first.");
    }
    if (this.phase !== "playing") {
      return fail("not_playing", "Guesses are only accepted during a round.");
    }
    if (player.role !== "competitor") {
      return fail("guess_not_allowed", "Spectators cannot guess.");
    }
    if (this.roundGuesses.get(player.id) !== "unused") {
      return fail("already_guessed", "You already used your guess this round.");
    }
    if (text.length > MAX_GUESS_LENGTH) {
      return fail("invalid_guess", "That guess is too long.");
    }
    const normalized = normalizeAnswer(text);
    if (!normalized) {
      return fail("invalid_guess", "Enter a guess.");
    }
    this.touch();
    if (this.answerDisplay && normalized === normalizeAnswer(this.answerDisplay)) {
      this.roundGuesses.set(player.id, "correct");
      this.beginReveal("solved", player.id);
      return { ok: true, value: undefined };
    }
    this.roundGuesses.set(player.id, "wrong");
    if (!this.hasEligibleGuess()) {
      this.beginReveal("exhausted", null);
    } else {
      this.publish();
    }
    return { ok: true, value: undefined };
  }

  skipRound(playerId: string): RoomResult<void> {
    const auth = this.requireHost(playerId);
    if (!auth.ok) {
      return auth;
    }
    if (this.phase !== "playing") {
      return fail("not_playing", "Skip is only available during a round.");
    }
    if (
      this.motionStartedAt === null ||
      this.clock.now() - this.motionStartedAt < MOTION_MS
    ) {
      return fail("skip_locked", "Skip is available after the letters finish moving.");
    }
    this.beginReveal("skipped", null);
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
    this.touch();
    this.publish();
    return { ok: true, value: player };
  }

  snapshotFor(playerId: string): RoomSnapshot | null {
    const you = this.players.get(playerId);
    if (!you) {
      return null;
    }
    const room: RoomView = {
      code: this.code,
      phase: this.phase,
      hostPlayerId: this.hostPlayerId,
      roundCount: this.roundCount,
      roundIndex: this.currentRound,
      contentMode: this.contentMode,
      categoryId: this.categoryId,
      categories: listPlayableCategories(this.catalog),
      players: [...this.players.values()].map((player) => ({
        playerId: player.id,
        nickname: player.nickname,
        role: player.role,
        isHost: player.id === this.hostPlayerId,
        connected: player.connected,
        score: player.score,
        roundGuess: this.roundGuesses.get(player.id) ?? null,
      })),
    };
    if (this.phase === "playing" || this.phase === "revealing") {
      if (this.motionStartedAt !== null) {
        room.motionStartedAt = this.motionStartedAt;
        room.skipUnlockedAt = this.motionStartedAt + MOTION_MS;
      }
      room.letters = this.letters;
      room.slots = this.slots;
      room.swapCount = this.swaps.length;
      room.startedSwaps = this.swaps
        .slice(0, this.startedSwapCount)
        .map((swap, index) => ({ index, a: swap.a, b: swap.b }));
      room.correctTiles = this.homes.flatMap((home, tileId) =>
        home === tileId ? [tileId] : [],
      );
      if (this.phase === "revealing") {
        room.homes = this.homes;
      }
      if (this.solvedAt !== null) {
        room.solvedAt = this.solvedAt;
      }
    }
    if (this.phase === "revealing" || this.phase === "results") {
      if (this.answerDisplay !== null) {
        room.answerDisplay = this.answerDisplay;
      }
      room.winnerPlayerId = this.winnerPlayerId;
      if (this.revealReason !== null) {
        room.revealReason = this.revealReason;
      }
      if (this.phase === "revealing" && this.revealStartedAt !== null) {
        room.revealEndsAt = this.revealStartedAt + REVEAL_MS;
      }
    }
    return {
      type: "room_snapshot",
      serverNow: this.clock.now(),
      you: {
        playerId: you.id,
        role: you.role,
        canGuess: this.canPlayerGuess(you),
      },
      room,
    };
  }

  sendSnapshot(playerId: string): void {
    const snapshot = this.snapshotFor(playerId);
    if (snapshot) {
      this.emitTo(playerId, snapshot);
    }
  }

  private takePrompt(): Prompt {
    const pool = enabledPromptPool(this.catalog, this.contentMode, this.categoryId);
    const poolIds = new Set(pool.map((prompt) => prompt.id));
    const usedInPool = this.usedPromptIds.filter((id) => poolIds.has(id));
    if (poolIds.size > 0 && usedInPool.length >= poolIds.size) {
      this.usedPromptIds = [];
    }
    const prompt = this.nextPrompt(this.usedPromptIds, this.contentMode, this.categoryId);
    this.usedPromptIds.push(prompt.id);
    return prompt;
  }

  private touch(): void {
    if (this.expired) {
      return;
    }
    this.clearIdleTimer();
    this.cancelIdle = this.clock.setTimeout(() => {
      this.cancelIdle = null;
      this.expire();
    }, IDLE_ROOM_MS);
  }

  private clearIdleTimer(): void {
    if (this.cancelIdle) {
      this.cancelIdle();
      this.cancelIdle = null;
    }
  }

  private startRound(): void {
    this.currentRound += 1;
    this.phase = "playing";
    this.motionStartedAt = this.clock.now();
    this.revealStartedAt = null;
    this.solvedAt = null;
    this.winnerPlayerId = null;
    this.revealReason = null;
    this.clearRevealTimer();
    this.clearSwapTimers();
    const prompt = this.takePrompt();
    this.answerDisplay = prompt.answerDisplay;
    const layout = layoutAnswer(prompt.answerDisplay);
    this.slots = layout.slots;
    if (this.shuffleLetters) {
      this.letters = this.shuffleLetters(layout.letters);
      this.homes = assignHomes(layout.letters, this.letters);
    } else {
      const scrambled = scrambleRound(layout.letters);
      this.letters = scrambled.letters;
      this.homes = scrambled.homes;
    }
    this.swaps = shuffleSwaps(disjointPairs(this.homes), () => Math.random());
    this.startedSwapCount = 0;
    this.roundGuesses.clear();
    for (const player of this.competitors()) {
      this.roundGuesses.set(player.id, "unused");
    }
    this.touch();
    this.publish();
    this.scheduleSwapAnnouncements();
  }

  private beginReveal(reason: RevealReason, winnerId: string | null): void {
    this.clearSwapTimers();
    this.startedSwapCount = this.swaps.length;
    this.phase = "revealing";
    this.revealStartedAt = this.clock.now();
    this.revealReason = reason;
    this.winnerPlayerId = winnerId;
    this.solvedAt = this.revealStartedAt;
    if (winnerId) {
      const winner = this.players.get(winnerId);
      if (winner) {
        winner.score += 1;
      }
    }
    this.clearRevealTimer();
    this.cancelReveal = this.clock.setTimeout(() => {
      this.cancelReveal = null;
      this.finishReveal();
    }, REVEAL_MS);
    this.touch();
    this.publish();
  }

  private finishReveal(): void {
    if (this.expired || this.phase !== "revealing") {
      return;
    }
    if (this.currentRound >= this.roundCount) {
      this.phase = "results";
      this.touch();
      this.publish();
      return;
    }
    this.startRound();
  }

  private canPlayerGuess(player: RoomPlayer): boolean {
    return (
      this.phase === "playing" &&
      player.role === "competitor" &&
      this.roundGuesses.get(player.id) === "unused"
    );
  }

  private hasEligibleGuess(): boolean {
    for (const player of this.competitors()) {
      if (this.roundGuesses.get(player.id) === "unused") {
        return true;
      }
    }
    return false;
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

  private applyLobbySettings(settings: RoomSettings): RoomResult<void> {
    if (this.phase !== "lobby") {
      return fail("already_started", "Settings are locked after the game starts.");
    }
    if (
      !Number.isInteger(settings.roundCount) ||
      settings.roundCount < MIN_ROUNDS ||
      settings.roundCount > MAX_ROUNDS
    ) {
      return fail("invalid_settings", "Round count must be an integer from 1 to 20.");
    }
    const contentMode = settings.contentMode ?? this.contentMode;
    const categoryId =
      contentMode === "random"
        ? null
        : settings.categoryId !== undefined
          ? settings.categoryId
          : this.categoryId;
    const contentError = validateContentSettings(this.catalog, contentMode, categoryId);
    if (contentError) {
      return fail("invalid_settings", contentError);
    }
    this.roundCount = settings.roundCount;
    this.contentMode = contentMode;
    this.categoryId = categoryId;
    return { ok: true, value: undefined };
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

    if (this.phase === "playing" && this.roundGuesses.get(player.id) === "unused") {
      this.roundGuesses.set(player.id, "forfeited");
    }
    if (player.id === this.hostPlayerId) {
      this.transferHost();
    }
    if (this.connectedCompetitors().length === 0) {
      this.expire();
      return;
    }
    if (this.phase === "playing" && !this.hasEligibleGuess()) {
      this.beginReveal("exhausted", null);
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

  private clearRevealTimer(): void {
    if (this.cancelReveal) {
      this.cancelReveal();
      this.cancelReveal = null;
    }
  }

  private clearSwapTimers(): void {
    for (const cancel of this.swapCancels) {
      cancel();
    }
    this.swapCancels.length = 0;
  }

  private scheduleSwapAnnouncements(): void {
    this.clearSwapTimers();
    const count = this.swaps.length;
    if (count === 0) {
      return;
    }
    const period = swapPeriodMs(count);
    for (let index = 0; index < count; index += 1) {
      const cancel = this.clock.setTimeout(() => {
        this.announceSwap(index);
      }, index * period);
      this.swapCancels.push(cancel);
    }
  }

  private announceSwap(index: number): void {
    if (this.expired || this.phase !== "playing" || index !== this.startedSwapCount) {
      return;
    }
    const swap = this.swaps[index];
    if (!swap) {
      return;
    }
    this.startedSwapCount = index + 1;
    const message = {
      type: "swap_started" as const,
      index,
      a: swap.a,
      b: swap.b,
      serverNow: this.clock.now(),
    };
    for (const player of this.players.values()) {
      this.emitTo(player.id, message);
    }
  }

  private expire(): void {
    if (this.expired) {
      return;
    }
    this.expired = true;
    this.clearRevealTimer();
    this.clearSwapTimers();
    this.clearIdleTimer();
    for (const player of this.players.values()) {
      this.emitTo(player.id, { type: "room_ended" });
    }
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
