import assert from "node:assert/strict";
import { test } from "node:test";
import {
  DISCONNECT_GRACE_MS,
  IDLE_ROOM_MS,
  MOTION_MS,
  REVEAL_MS,
} from "../shared/constants.js";
import { applySwaps, identityOccupant, letterTiles, swapPeriodMs } from "../shared/swaps.js";
import type { RoomView, ServerMessage } from "../shared/protocol.js";
import { createFakeClock } from "./clock.js";
import { parseCatalog, samplePrompt, type Catalog } from "./content.js";
import { createHostPlayer, Room } from "./room.js";

const TEST_CATALOG = parseCatalog(
  [
    { id: "phrases", slug: "phrases", name: "Phrases", enabled: true },
    { id: "bathroom", slug: "bathroom", name: "Bathroom", enabled: true },
  ],
  [
    { id: "dont-panic", categoryId: "phrases", answerDisplay: "Don't Panic", enabled: true },
    { id: "hello-world", categoryId: "phrases", answerDisplay: "Hello World", enabled: true },
    { id: "piece-of-cake", categoryId: "phrases", answerDisplay: "Piece of Cake", enabled: true },
    { id: "toothbrush", categoryId: "bathroom", answerDisplay: "Toothbrush", enabled: true },
    { id: "soap-dish", categoryId: "bathroom", answerDisplay: "Soap Dish", enabled: true },
  ],
);

function pairwiseScramble(letters: string[]): string[] {
  const next = [...letters];
  for (let i = 0; i + 1 < next.length; i += 2) {
    const left = next[i]!;
    next[i] = next[i + 1]!;
    next[i + 1] = left;
  }
  return next;
}

function originalLettersFromPlaying(room: RoomView): string[] | null {
  const letters = room.letters;
  if (!letters) {
    return null;
  }
  if (room.homes) {
    const original = letters.map(() => "");
    for (let tile = 0; tile < letters.length; tile += 1) {
      const home = room.homes[tile];
      if (home === undefined) {
        return null;
      }
      original[home] = letters[tile]!;
    }
    return original;
  }
  const started = [...(room.startedSwaps ?? [])].sort((a, b) => a.index - b.index);
  if (room.swapCount === 0) {
    return [...letters];
  }
  if (room.swapCount != null && started.length >= room.swapCount) {
    const occupant = applySwaps(
      identityOccupant(letters.length),
      started.map((swap) => ({ a: swap.a, b: swap.b })),
    );
    return occupant.map((tileId) => letters[tileId]!);
  }
  return null;
}

function setup(
  nickname = "Ada",
  answers = ["Don't Panic", "Hello World", "Piece of Cake"],
  catalog: Catalog = TEST_CATALOG,
  shuffleLetters: (letters: string[]) => string[] = (letters) => letters,
) {
  const clock = createFakeClock(10_000);
  const messages: { playerId: string; message: ServerMessage }[] = [];
  const removed: string[] = [];
  let expired = false;
  let promptIndex = 0;
  const hostResult = createHostPlayer("host", nickname, clock.now());
  assert.equal(hostResult.ok, true);
  if (!hostResult.ok) {
    throw new Error("expected host");
  }
  const host = hostResult.value;
  const room = new Room("room-1", "ABCD", host, {
    clock,
    emitTo: (playerId, message) => {
      messages.push({ playerId, message });
    },
    onExpire: () => {
      expired = true;
    },
    onPlayerRemoved: (playerId) => {
      removed.push(playerId);
    },
    catalog,
    nextPrompt: () => {
      const answerDisplay = answers[promptIndex % answers.length]!;
      const id = `prompt-${promptIndex}`;
      promptIndex += 1;
      return { id, answerDisplay };
    },
    shuffleLetters,
  });
  return {
    clock,
    messages,
    removed,
    isExpired: () => expired,
    room,
    host,
    join(id: string, name: string) {
      return room.join(id, name);
    },
  };
}

function snapshotPlayers(room: Room, viewerId: string) {
  const snapshot = room.snapshotFor(viewerId);
  assert.ok(snapshot);
  return snapshot.room.players;
}

test("host is a competitor in lobby", () => {
  const { room, host } = setup();
  const snapshot = room.snapshotFor(host.id);
  assert.ok(snapshot);
  assert.equal(snapshot.room.phase, "lobby");
  assert.equal(snapshot.you.role, "competitor");
  assert.equal(snapshot.room.players[0]?.isHost, true);
  assert.equal(snapshot.room.roundCount, 5);
});

test("join requires a unique nickname case-insensitively", () => {
  const { join } = setup("Alex");
  const taken = join("p2", "alex");
  assert.equal(taken.ok, false);
  if (!taken.ok) {
    assert.equal(taken.code, "nickname_taken");
  }
  const ok = join("p2", "Blair");
  assert.equal(ok.ok, true);
});

test("ninth competitor is rejected in lobby", () => {
  const { join } = setup();
  for (let i = 0; i < 7; i++) {
    const result = join(`p${i}`, `Player${i}`);
    assert.equal(result.ok, true);
  }
  const ninth = join("p8", "Player8");
  assert.equal(ninth.ok, false);
  if (!ninth.ok) {
    assert.equal(ninth.code, "room_full");
  }
});

test("start requires two connected competitors and host", () => {
  const { room, host, join } = setup();
  const tooFew = room.startGame(host.id);
  assert.equal(tooFew.ok, false);
  if (!tooFew.ok) {
    assert.equal(tooFew.code, "too_few_players");
  }
  join("p2", "Blair");
  const guestStart = room.startGame("p2");
  assert.equal(guestStart.ok, false);
  if (!guestStart.ok) {
    assert.equal(guestStart.code, "not_host");
  }
  const started = room.startGame(host.id);
  assert.equal(started.ok, true);
  assert.equal(room.getPhase(), "playing");
});

test("joins after start become spectators, ninth spectator rejected", () => {
  const { room, host, join } = setup();
  join("p2", "Blair");
  assert.equal(room.startGame(host.id).ok, true);
  for (let i = 0; i < 8; i++) {
    const result = join(`s${i}`, `Spec${i}`);
    assert.equal(result.ok, true);
    if (result.ok) {
      assert.equal(result.value.role, "spectator");
    }
  }
  const extra = join("s8", "Spec8");
  assert.equal(extra.ok, false);
  if (!extra.ok) {
    assert.equal(extra.code, "spectators_full");
  }
});

test("host can set round count 1-20 in lobby and it locks after start", () => {
  const { room, host, join } = setup();
  assert.equal(room.updateSettings(host.id, { roundCount: 7 }).ok, true);
  assert.equal(room.snapshotFor(host.id)?.room.roundCount, 7);
  const bad = room.updateSettings(host.id, { roundCount: 21 });
  assert.equal(bad.ok, false);
  join("p2", "Blair");
  assert.equal(room.startGame(host.id).ok, true);
  const locked = room.updateSettings(host.id, { roundCount: 3 });
  assert.equal(locked.ok, false);
  if (!locked.ok) {
    assert.equal(locked.code, "already_started");
  }
});

test("lobby disconnect grace then drop releases nickname and seat", () => {
  const { room, host, join, clock, removed, isExpired } = setup();
  join("p2", "Blair");
  room.onDisconnect("p2");
  assert.equal(room.getPlayer("p2")?.connected, false);
  clock.advance(DISCONNECT_GRACE_MS - 1);
  assert.ok(room.getPlayer("p2"));
  clock.advance(1);
  assert.equal(room.getPlayer("p2"), undefined);
  assert.deepEqual(removed, ["p2"]);
  assert.equal(isExpired(), false);
  const rejoin = join("p3", "Blair");
  assert.equal(rejoin.ok, true);
  room.onDisconnect(host.id);
  room.onDisconnect("p3");
  clock.advance(DISCONNECT_GRACE_MS);
  assert.equal(isExpired(), true);
});

test("lobby resume within grace restores the same seat", () => {
  const { room, join, clock } = setup();
  join("p2", "Blair");
  room.onDisconnect("p2");
  clock.advance(DISCONNECT_GRACE_MS - 1);
  const resumed = room.onReconnect("p2");
  assert.equal(resumed.ok, true);
  assert.equal(room.getPlayer("p2")?.connected, true);
  clock.advance(DISCONNECT_GRACE_MS);
  assert.ok(room.getPlayer("p2"));
});

test("lobby reconnect at 45s is rejected even if the grace timer has not fired", () => {
  const { room, join, clock, removed } = setup();
  join("p2", "Blair");
  room.onDisconnect("p2");
  clock.advanceNow(DISCONNECT_GRACE_MS);
  assert.ok(room.getPlayer("p2"));
  const late = room.onReconnect("p2");
  assert.equal(late.ok, false);
  if (!late.ok) {
    assert.equal(late.code, "resume_failed");
  }
  assert.equal(room.getPlayer("p2"), undefined);
  assert.deepEqual(removed, ["p2"]);
  clock.runDueTimers();
  assert.equal(room.getPlayer("p2"), undefined);
  assert.deepEqual(removed, ["p2"]);
  const replacement = join("p3", "Blair");
  assert.equal(replacement.ok, true);
});

test("host transfer after 45s goes to the longest-tenured connected competitor", () => {
  const { room, host, join, clock } = setup();
  join("p2", "Blair");
  clock.advance(5);
  join("p3", "Casey");
  room.onDisconnect(host.id);
  clock.advance(DISCONNECT_GRACE_MS);
  assert.equal(room.getHostPlayerId(), "p2");
  assert.equal(room.getPlayer(host.id), undefined);
  const reclaim = room.startGame(host.id);
  assert.equal(reclaim.ok, false);
});

test("host reconnect within grace keeps host", () => {
  const { room, host, join, clock } = setup();
  join("p2", "Blair");
  room.onDisconnect(host.id);
  clock.advance(DISCONNECT_GRACE_MS - 1);
  assert.equal(room.onReconnect(host.id).ok, true);
  assert.equal(room.getHostPlayerId(), host.id);
  clock.advance(DISCONNECT_GRACE_MS);
  assert.equal(room.getHostPlayerId(), host.id);
});

test("active disconnect keeps the seat after grace and does not restore host", () => {
  const { room, host, join, clock, isExpired } = setup();
  join("p2", "Blair");
  assert.equal(room.startGame(host.id).ok, true);
  room.onDisconnect(host.id);
  clock.advance(DISCONNECT_GRACE_MS);
  assert.ok(room.getPlayer(host.id));
  assert.equal(room.getPlayer(host.id)?.connected, false);
  assert.equal(room.getHostPlayerId(), "p2");
  assert.equal(isExpired(), false);
  const late = room.onReconnect(host.id);
  assert.equal(late.ok, true);
  if (late.ok) {
    assert.equal(late.value.id, host.id);
    assert.equal(late.value.score, 0);
  }
  assert.equal(room.getHostPlayerId(), "p2");
  const players = snapshotPlayers(room, host.id);
  assert.equal(players.find((player) => player.playerId === host.id)?.isHost, false);
});

test("reserved active seat blocks a ninth competitor; spectators are allowed", () => {
  const { room, host, join, clock } = setup();
  for (let i = 0; i < 7; i++) {
    assert.equal(join(`p${i}`, `Player${i}`).ok, true);
  }
  assert.equal(room.startGame(host.id).ok, true);
  room.onDisconnect("p0");
  clock.advance(DISCONNECT_GRACE_MS);
  const stolen = join("new", "Newbie");
  assert.equal(stolen.ok, true);
  if (stolen.ok) {
    assert.equal(stolen.value.role, "spectator");
  }
});

test("room expires when no connected competitor remains after grace", () => {
  const { room, host, join, clock, isExpired } = setup();
  join("p2", "Blair");
  assert.equal(room.startGame(host.id).ok, true);
  room.onDisconnect(host.id);
  room.onDisconnect("p2");
  clock.advance(DISCONNECT_GRACE_MS);
  assert.equal(isExpired(), true);
  assert.equal(room.onReconnect(host.id).ok, false);
});

test("playing spectator reconnects within grace", () => {
  const { room, host, join, clock } = setup();
  join("p2", "Blair");
  assert.equal(room.startGame(host.id).ok, true);
  assert.equal(join("s1", "Spec").ok, true);
  room.onDisconnect("s1");
  clock.advance(DISCONNECT_GRACE_MS - 1);
  assert.equal(room.onReconnect("s1").ok, true);
  assert.equal(room.getPlayer("s1")?.connected, true);
  assert.equal(room.getPlayer("s1")?.role, "spectator");
  clock.advance(DISCONNECT_GRACE_MS);
  assert.ok(room.getPlayer("s1"));
});

test("playing spectator reconnect at 45s is rejected even if the grace timer has not fired", () => {
  const { room, host, join, clock, removed } = setup();
  join("p2", "Blair");
  assert.equal(room.startGame(host.id).ok, true);
  assert.equal(join("s1", "Spec").ok, true);
  room.onDisconnect("s1");
  clock.advanceNow(DISCONNECT_GRACE_MS);
  assert.ok(room.getPlayer("s1"));
  const late = room.onReconnect("s1");
  assert.equal(late.ok, false);
  if (!late.ok) {
    assert.equal(late.code, "resume_failed");
  }
  assert.equal(room.getPlayer("s1"), undefined);
  assert.deepEqual(removed, ["s1"]);
  clock.runDueTimers();
  assert.equal(room.getPlayer("s1"), undefined);
  assert.deepEqual(removed, ["s1"]);
  const replacement = join("new", "Spec");
  assert.equal(replacement.ok, true);
  if (replacement.ok) {
    assert.equal(replacement.value.role, "spectator");
    assert.notEqual(replacement.value.id, "s1");
  }
});

test("playing competitor late resume at 45s succeeds even if the grace timer has not fired", () => {
  const { room, host, join, clock, removed } = setup();
  join("p2", "Blair");
  assert.equal(room.startGame(host.id).ok, true);
  const competitor = room.getPlayer("p2");
  assert.ok(competitor);
  competitor.score = 12;
  room.onDisconnect("p2");
  clock.advanceNow(DISCONNECT_GRACE_MS);
  const late = room.onReconnect("p2");
  assert.equal(late.ok, true);
  if (late.ok) {
    assert.equal(late.value.id, "p2");
    assert.equal(late.value.score, 12);
  }
  assert.equal(room.getPlayer("p2")?.connected, true);
  clock.runDueTimers();
  assert.ok(room.getPlayer("p2"));
  assert.equal(room.getPlayer("p2")?.score, 12);
  assert.deepEqual(removed, []);
});

test("playing spectator is removed after grace and slot is freed", () => {
  const { room, host, join, clock, removed } = setup();
  join("p2", "Blair");
  assert.equal(room.startGame(host.id).ok, true);
  for (let i = 0; i < 8; i++) {
    assert.equal(join(`s${i}`, `Spec${i}`).ok, true);
  }
  assert.equal(join("extra", "Extra").ok, false);
  room.onDisconnect("s0");
  clock.advance(DISCONNECT_GRACE_MS);
  assert.equal(room.getPlayer("s0"), undefined);
  assert.deepEqual(removed, ["s0"]);
  const late = room.onReconnect("s0");
  assert.equal(late.ok, false);
  if (!late.ok) {
    assert.equal(late.code, "resume_failed");
  }
  const replacement = join("new", "Spec0");
  assert.equal(replacement.ok, true);
  if (replacement.ok) {
    assert.equal(replacement.value.role, "spectator");
    assert.notEqual(replacement.value.id, "s0");
  }
});

test("spectators cannot become host", () => {
  const { room, host, join, clock } = setup();
  join("p2", "Blair");
  assert.equal(room.startGame(host.id).ok, true);
  join("s1", "Spec");
  room.onDisconnect(host.id);
  room.onDisconnect("p2");
  clock.advance(DISCONNECT_GRACE_MS);
  assert.notEqual(room.getHostPlayerId(), "s1");
});

test("playing payload at round start cannot reconstruct the answer", () => {
  const { room, host, join, messages } = setup(
    "Ada",
    ["Don't Panic", "Hello World", "Piece of Cake"],
    TEST_CATALOG,
    pairwiseScramble,
  );
  join("p2", "Blair");
  messages.length = 0;
  assert.equal(room.startGame(host.id).ok, true);
  const snapshot = room.snapshotFor(host.id);
  assert.ok(snapshot);
  assert.equal(snapshot.room.phase, "playing");
  const received = messages
    .filter((entry) => entry.playerId === host.id)
    .map((entry) => entry.message);
  assert.ok(received.length > 0);
  assert.equal(
    received.some((message) => JSON.stringify(message).toLowerCase().includes("don't panic")),
    false,
  );
  assert.equal("homes" in snapshot.room, false);
  assert.equal("answerDisplay" in snapshot.room, false);
  assert.equal(originalLettersFromPlaying(snapshot.room), null);
});

test("partway through a round, only started swaps are sent, including on resume", () => {
  const { room, host, join, clock } = setup(
    "Ada",
    ["Don't Panic", "Hello World", "Piece of Cake"],
    TEST_CATALOG,
    pairwiseScramble,
  );
  join("p2", "Blair");
  assert.equal(room.startGame(host.id).ok, true);
  const started = room.snapshotFor(host.id);
  assert.ok(started);
  assert.equal(started.room.phase, "playing");
  const swapCount = started.room.swapCount ?? 0;
  assert.ok(swapCount > 2);
  assert.deepEqual(started.room.startedSwaps ?? [], []);

  clock.advance(swapPeriodMs(swapCount));
  const live = room.snapshotFor(host.id);
  assert.ok(live);
  const liveSwaps = live.room.startedSwaps ?? [];
  assert.ok(liveSwaps.length > 0);
  assert.ok(liveSwaps.length < swapCount);
  assert.equal("homes" in live.room, false);
  assert.equal(
    liveSwaps.every((swap, index) => swap.index === index),
    true,
  );

  room.onDisconnect("p2");
  assert.equal(room.onReconnect("p2").ok, true);
  const resumed = room.snapshotFor("p2");
  assert.ok(resumed);
  assert.deepEqual(resumed.room.startedSwaps, liveSwaps);
  assert.equal(resumed.room.swapCount, swapCount);
  assert.equal("homes" in resumed.room, false);
});

test("playing snapshot has no answer field", () => {
  const { room, host, join } = setup();
  join("p2", "Blair");
  room.startGame(host.id);
  const snapshot = room.snapshotFor(host.id);
  assert.ok(snapshot);
  assert.equal(snapshot.room.phase, "playing");
  assert.equal(snapshot.you.canGuess, true);
  assert.equal(snapshot.room.roundIndex, 1);
  assert.ok(snapshot.room.letters);
  assert.ok(snapshot.room.slots);
  assert.equal("homes" in snapshot.room, false);
  assert.equal(typeof snapshot.room.swapCount, "number");
  assert.ok(snapshot.room.startedSwaps);
  assert.ok(snapshot.room.correctTiles);
  assert.equal("answer" in snapshot.room, false);
  assert.equal("answerDisplay" in snapshot.room, false);
  assert.equal("solvedAt" in snapshot.room, false);
});

test("two correct guesses in sequence produce one winner and +1 once", () => {
  const { room, host, join } = setup();
  join("p2", "Blair");
  assert.equal(room.startGame(host.id).ok, true);
  assert.equal(room.submitGuess(host.id, "Don't Panic").ok, true);
  const late = room.submitGuess("p2", "Don't Panic");
  assert.equal(late.ok, false);
  if (!late.ok) {
    assert.equal(late.code, "not_playing");
  }
  const snapshot = room.snapshotFor(host.id);
  assert.ok(snapshot);
  assert.equal(snapshot.room.phase, "revealing");
  assert.equal(snapshot.room.winnerPlayerId, host.id);
  assert.equal(snapshot.room.answerDisplay, "Don't Panic");
  assert.equal(room.getPlayer(host.id)?.score, 1);
  assert.equal(room.getPlayer("p2")?.score, 0);
});

test("resume after a guess in the same round cannot guess again", () => {
  const { room, host, join, clock } = setup();
  join("p2", "Blair");
  assert.equal(room.startGame(host.id).ok, true);
  assert.equal(room.submitGuess("p2", "wrong").ok, true);
  room.onDisconnect("p2");
  clock.advance(DISCONNECT_GRACE_MS - 1);
  assert.equal(room.onReconnect("p2").ok, true);
  const snapshot = room.snapshotFor("p2");
  assert.equal(snapshot?.you.canGuess, false);
  const again = room.submitGuess("p2", "Don't Panic");
  assert.equal(again.ok, false);
  if (!again.ok) {
    assert.equal(again.code, "already_guessed");
  }
});

test("resume within 45s with unused guess can still guess", () => {
  const { room, host, join, clock } = setup();
  join("p2", "Blair");
  assert.equal(room.startGame(host.id).ok, true);
  room.onDisconnect("p2");
  clock.advance(DISCONNECT_GRACE_MS - 1);
  assert.equal(room.onReconnect("p2").ok, true);
  const snapshot = room.snapshotFor("p2");
  assert.equal(snapshot?.you.playerId, "p2");
  assert.equal(snapshot?.you.canGuess, true);
  assert.equal(room.submitGuess("p2", "dont panic").ok, true);
  assert.equal(room.getPlayer("p2")?.score, 1);
});

test("disconnect 45s with unused guess forfeits and auto-reveals if last eligible", () => {
  const { room, host, join, clock } = setup();
  join("p2", "Blair");
  assert.equal(room.startGame(host.id).ok, true);
  assert.equal(room.submitGuess(host.id, "nope").ok, true);
  assert.equal(room.getPhase(), "playing");
  room.onDisconnect("p2");
  assert.equal(room.getPhase(), "playing");
  clock.advance(DISCONNECT_GRACE_MS);
  const snapshot = room.snapshotFor(host.id);
  assert.ok(snapshot);
  assert.equal(snapshot.room.phase, "revealing");
  assert.equal(snapshot.room.revealReason, "exhausted");
  assert.equal(snapshot.room.winnerPlayerId, null);
  assert.equal(room.getPlayer(host.id)?.score, 0);
  assert.equal(room.getPlayer("p2")?.score, 0);
  const p2 = snapshot.room.players.find((player) => player.playerId === "p2");
  assert.equal(p2?.roundGuess, "forfeited");
});

test("late resume after forfeit keeps seat and score and cannot guess", () => {
  const { room, host, join, clock } = setup();
  join("p2", "Blair");
  assert.equal(room.startGame(host.id).ok, true);
  const competitor = room.getPlayer("p2");
  assert.ok(competitor);
  competitor.score = 3;
  room.onDisconnect("p2");
  clock.advance(DISCONNECT_GRACE_MS);
  const resumed = room.onReconnect("p2");
  assert.equal(resumed.ok, true);
  const snapshot = room.snapshotFor("p2");
  assert.ok(snapshot);
  assert.equal(snapshot.you.playerId, "p2");
  assert.equal(snapshot.you.role, "competitor");
  assert.equal(snapshot.you.canGuess, false);
  assert.equal(room.getPlayer("p2")?.score, 3);
  assert.equal(snapshot.room.players.find((player) => player.playerId === "p2")?.roundGuess, "forfeited");
});

test("late resume in a later round restores one new guess and keeps score", () => {
  const { room, host, join, clock } = setup();
  join("p2", "Blair");
  assert.equal(room.updateSettings(host.id, { roundCount: 2 }).ok, true);
  assert.equal(room.startGame(host.id).ok, true);
  const competitor = room.getPlayer("p2");
  assert.ok(competitor);
  competitor.score = 4;
  room.onDisconnect("p2");
  clock.advance(DISCONNECT_GRACE_MS);
  assert.equal(room.snapshotFor(host.id)?.you.canGuess, true);
  clock.advance(MOTION_MS);
  assert.equal(room.skipRound(host.id).ok, true);
  clock.advance(REVEAL_MS);
  assert.equal(room.getPhase(), "playing");
  assert.equal(room.snapshotFor(host.id)?.room.roundIndex, 2);
  const resumed = room.onReconnect("p2");
  assert.equal(resumed.ok, true);
  const snapshot = room.snapshotFor("p2");
  assert.ok(snapshot);
  assert.equal(snapshot.you.canGuess, true);
  assert.equal(room.getPlayer("p2")?.score, 4);
  assert.equal(room.submitGuess("p2", "Hello World").ok, true);
  assert.equal(room.getPlayer("p2")?.score, 5);
});

test("late resume of former host cannot skip", () => {
  const { room, host, join, clock } = setup();
  join("p2", "Blair");
  assert.equal(room.startGame(host.id).ok, true);
  room.onDisconnect(host.id);
  clock.advance(DISCONNECT_GRACE_MS);
  assert.equal(room.getHostPlayerId(), "p2");
  assert.equal(room.onReconnect(host.id).ok, true);
  clock.advance(MOTION_MS);
  const skip = room.skipRound(host.id);
  assert.equal(skip.ok, false);
  if (!skip.ok) {
    assert.equal(skip.code, "not_host");
  }
  assert.equal(room.skipRound("p2").ok, true);
});

test("all others wrong while one player is in grace stays playing", () => {
  const { room, host, join, clock } = setup();
  join("p2", "Blair");
  assert.equal(room.startGame(host.id).ok, true);
  room.onDisconnect("p2");
  assert.equal(room.submitGuess(host.id, "wrong").ok, true);
  clock.advance(DISCONNECT_GRACE_MS - 1);
  assert.equal(room.getPhase(), "playing");
  const snapshot = room.snapshotFor(host.id);
  assert.equal(snapshot?.room.phase, "playing");
  assert.equal("answerDisplay" in (snapshot?.room ?? {}), false);
});

test("skip at 29s is rejected and skip at 30s reveals with 0 points", () => {
  const { room, host, join, clock } = setup();
  join("p2", "Blair");
  assert.equal(room.startGame(host.id).ok, true);
  const started = room.snapshotFor(host.id);
  assert.ok(started);
  assert.equal(typeof started.room.motionStartedAt, "number");
  assert.equal(started.room.skipUnlockedAt, (started.room.motionStartedAt ?? 0) + MOTION_MS);
  clock.advance(MOTION_MS - 1);
  const early = room.skipRound(host.id);
  assert.equal(early.ok, false);
  if (!early.ok) {
    assert.equal(early.code, "skip_locked");
  }
  assert.equal(room.getPhase(), "playing");
  clock.advance(1);
  assert.equal(room.skipRound(host.id).ok, true);
  const snapshot = room.snapshotFor(host.id);
  assert.ok(snapshot);
  assert.equal(snapshot.room.phase, "revealing");
  assert.equal(snapshot.room.revealReason, "skipped");
  assert.equal(snapshot.room.winnerPlayerId, null);
  assert.equal(room.getPlayer(host.id)?.score, 0);
  assert.equal(room.getPlayer("p2")?.score, 0);
});

test("Don't matches dont and cafe does not match café", () => {
  const { room, host, join } = setup("Ada", ["Don't Panic", "café"]);
  join("p2", "Blair");
  assert.equal(room.startGame(host.id).ok, true);
  assert.equal(room.submitGuess(host.id, "dont panic").ok, true);
  assert.equal(room.getPlayer(host.id)?.score, 1);
  const { room: accentRoom, host: accentHost, join: accentJoin } = setup("Ada", ["café"]);
  accentJoin("p2", "Blair");
  assert.equal(accentRoom.startGame(accentHost.id).ok, true);
  assert.equal(accentRoom.submitGuess(accentHost.id, "cafe").ok, true);
  assert.equal(accentRoom.getPhase(), "playing");
  assert.equal(accentRoom.getPlayer(accentHost.id)?.score, 0);
  assert.equal(accentRoom.submitGuess("p2", "café").ok, true);
  assert.equal(accentRoom.getPlayer("p2")?.score, 1);
});

test("spectators cannot guess", () => {
  const { room, host, join } = setup();
  join("p2", "Blair");
  assert.equal(room.startGame(host.id).ok, true);
  assert.equal(join("s1", "Spec").ok, true);
  const guessed = room.submitGuess("s1", "Don't Panic");
  assert.equal(guessed.ok, false);
  if (!guessed.ok) {
    assert.equal(guessed.code, "guess_not_allowed");
  }
  assert.equal(room.snapshotFor("s1")?.you.canGuess, false);
});

test("reveal lasts 4s then starts the next round or results", () => {
  const { room, host, join, clock } = setup();
  join("p2", "Blair");
  assert.equal(room.updateSettings(host.id, { roundCount: 1 }).ok, true);
  assert.equal(room.startGame(host.id).ok, true);
  assert.equal(room.submitGuess(host.id, "Don't Panic").ok, true);
  clock.advance(REVEAL_MS - 1);
  assert.equal(room.getPhase(), "revealing");
  clock.advance(1);
  assert.equal(room.getPhase(), "results");
  assert.equal(room.snapshotFor(host.id)?.room.answerDisplay, "Don't Panic");
});

function solvedTiles(snapshot: NonNullable<ReturnType<Room["snapshotFor"]>>) {
  const letters = snapshot.room.letters ?? [];
  const homes = snapshot.room.homes ?? [];
  const slots = snapshot.room.slots ?? [];
  const motionStartedAt = snapshot.room.motionStartedAt ?? 0;
  const solvedAt = snapshot.room.solvedAt ?? null;
  const revealed = letterTiles(
    slots,
    letters,
    homes,
    snapshot.serverNow + 20_000,
    motionStartedAt,
    solvedAt,
  );
  const finished = letterTiles(
    slots,
    letters,
    homes,
    motionStartedAt + MOTION_MS,
    motionStartedAt,
    null,
  );
  return { revealed, finished };
}

test("solve reveal immediately displays the solved arrangement", () => {
  const { room, host, join, clock } = setup();
  join("p2", "Blair");
  assert.equal(room.startGame(host.id).ok, true);
  const started = room.snapshotFor(host.id);
  assert.ok(started?.room.motionStartedAt);
  clock.advance(10_000);
  assert.equal(room.submitGuess(host.id, "Don't Panic").ok, true);
  const snapshot = room.snapshotFor(host.id);
  assert.ok(snapshot);
  assert.equal(snapshot.room.phase, "revealing");
  assert.equal(snapshot.room.solvedAt, started.room.motionStartedAt! + 10_000);
  const { revealed, finished } = solvedTiles(snapshot);
  assert.deepEqual(
    revealed.map((tile) => [tile.id, tile.x, tile.y]),
    finished.map((tile) => [tile.id, tile.x, tile.y]),
  );
});

test("skip reveal immediately displays the solved arrangement", () => {
  const { room, host, join, clock } = setup();
  join("p2", "Blair");
  assert.equal(room.startGame(host.id).ok, true);
  const started = room.snapshotFor(host.id);
  assert.ok(started?.room.motionStartedAt);
  clock.advance(MOTION_MS);
  assert.equal(room.skipRound(host.id).ok, true);
  const snapshot = room.snapshotFor(host.id);
  assert.ok(snapshot);
  assert.equal(snapshot.room.solvedAt, started.room.motionStartedAt! + MOTION_MS);
  const { revealed, finished } = solvedTiles(snapshot);
  assert.deepEqual(
    revealed.map((tile) => [tile.id, tile.x, tile.y]),
    finished.map((tile) => [tile.id, tile.x, tile.y]),
  );
});

test("lobby snapshots include content mode and playable categories", () => {
  const { room, host } = setup();
  const snapshot = room.snapshotFor(host.id);
  assert.ok(snapshot);
  assert.equal(snapshot.room.contentMode, "random");
  assert.equal(snapshot.room.categoryId, null);
  assert.deepEqual(snapshot.room.categories, [
    { id: "phrases", name: "Phrases" },
    { id: "bathroom", name: "Bathroom" },
  ]);
});

test("host can lock random vs category settings at start", () => {
  const { room, host, join } = setup();
  const missing = room.updateSettings(host.id, {
    roundCount: 5,
    contentMode: "category",
    categoryId: null,
  });
  assert.equal(missing.ok, false);
  if (!missing.ok) {
    assert.equal(missing.code, "invalid_settings");
  }
  const unknown = room.updateSettings(host.id, {
    roundCount: 5,
    contentMode: "category",
    categoryId: "nope",
  });
  assert.equal(unknown.ok, false);
  join("p2", "Blair");
  const saved = room.updateSettings(host.id, {
    roundCount: 3,
    contentMode: "category",
    categoryId: "bathroom",
  });
  assert.equal(saved.ok, true);
  const snapshot = room.snapshotFor(host.id);
  assert.equal(snapshot?.room.contentMode, "category");
  assert.equal(snapshot?.room.categoryId, "bathroom");
  assert.equal(snapshot?.room.roundCount, 3);
  assert.equal(room.startGame(host.id).ok, true);
  const locked = room.updateSettings(host.id, {
    roundCount: 1,
    contentMode: "random",
    categoryId: null,
  });
  assert.equal(locked.ok, false);
  if (!locked.ok) {
    assert.equal(locked.code, "already_started");
  }
  const playing = room.snapshotFor(host.id);
  assert.equal(playing?.room.contentMode, "category");
  assert.equal(playing?.room.categoryId, "bathroom");
  assert.equal("answerDisplay" in (playing?.room ?? {}), false);
});

test("start applies unsaved lobby settings and rejects invalid ones without starting", () => {
  const { room, host, join } = setup();
  join("p2", "Blair");
  assert.equal(
    room.updateSettings(host.id, {
      roundCount: 5,
      contentMode: "random",
      categoryId: null,
    }).ok,
    true,
  );
  const invalid = room.startGame(host.id, {
    roundCount: 8,
    contentMode: "category",
    categoryId: null,
  });
  assert.equal(invalid.ok, false);
  if (!invalid.ok) {
    assert.equal(invalid.code, "invalid_settings");
  }
  const afterInvalid = room.snapshotFor(host.id);
  assert.equal(afterInvalid?.room.phase, "lobby");
  assert.equal(afterInvalid?.room.roundCount, 5);
  assert.equal(afterInvalid?.room.contentMode, "random");
  assert.equal(afterInvalid?.room.categoryId, null);
  assert.equal(
    room.startGame(host.id, {
      roundCount: 3,
      contentMode: "category",
      categoryId: "bathroom",
    }).ok,
    true,
  );
  const playing = room.snapshotFor(host.id);
  assert.equal(playing?.room.phase, "playing");
  assert.equal(playing?.room.roundCount, 3);
  assert.equal(playing?.room.contentMode, "category");
  assert.equal(playing?.room.categoryId, "bathroom");
});

test("category mode samples only that category and resets after exhaustion", () => {
  const clock = createFakeClock(10_000);
  const hostResult = createHostPlayer("host", "Ada", clock.now());
  assert.equal(hostResult.ok, true);
  if (!hostResult.ok) {
    throw new Error("expected host");
  }
  const room = new Room("room-1", "ABCD", hostResult.value, {
    clock,
    emitTo: () => {},
    onExpire: () => {},
    onPlayerRemoved: () => {},
    catalog: TEST_CATALOG,
    nextPrompt: (usedIds, mode, categoryId) =>
      samplePrompt(TEST_CATALOG, { usedIds, mode, categoryId }, () => 0),
    shuffleLetters: (letters) => letters,
  });
  assert.equal(room.join("p2", "Blair").ok, true);
  assert.equal(
    room.updateSettings(hostResult.value.id, {
      roundCount: 3,
      contentMode: "category",
      categoryId: "bathroom",
    }).ok,
    true,
  );
  assert.equal(room.startGame(hostResult.value.id).ok, true);
  assert.equal(room.snapshotFor(hostResult.value.id)?.room.letters?.join(""), "Toothbrush");
  clock.advance(MOTION_MS);
  assert.equal(room.skipRound(hostResult.value.id).ok, true);
  assert.equal(room.snapshotFor(hostResult.value.id)?.room.answerDisplay, "Toothbrush");
  clock.advance(REVEAL_MS);
  assert.equal(room.snapshotFor(hostResult.value.id)?.room.letters?.join(""), "SoapDish");
  clock.advance(MOTION_MS);
  assert.equal(room.skipRound(hostResult.value.id).ok, true);
  assert.equal(room.snapshotFor(hostResult.value.id)?.room.answerDisplay, "Soap Dish");
  clock.advance(REVEAL_MS);
  assert.equal(room.snapshotFor(hostResult.value.id)?.room.letters?.join(""), "Toothbrush");
});

test("exhausted reveal immediately displays the solved arrangement", () => {
  const { room, host, join, clock } = setup();
  join("p2", "Blair");
  assert.equal(room.startGame(host.id).ok, true);
  const started = room.snapshotFor(host.id);
  assert.ok(started?.room.motionStartedAt);
  clock.advance(5_000);
  assert.equal(room.submitGuess(host.id, "nope").ok, true);
  assert.equal(room.submitGuess("p2", "nope").ok, true);
  const snapshot = room.snapshotFor(host.id);
  assert.ok(snapshot);
  assert.equal(snapshot.room.phase, "revealing");
  assert.equal(snapshot.room.solvedAt, started.room.motionStartedAt! + 5_000);
  const { revealed, finished } = solvedTiles(snapshot);
  assert.deepEqual(
    revealed.map((tile) => [tile.id, tile.x, tile.y]),
    finished.map((tile) => [tile.id, tile.x, tile.y]),
  );
});

test("swap announcements do not reset idle expiry", () => {
  const { room, host, join, clock, isExpired } = setup(
    "Ada",
    ["Don't Panic", "Hello World", "Piece of Cake"],
    TEST_CATALOG,
    pairwiseScramble,
  );
  join("p2", "Blair");
  assert.equal(room.startGame(host.id).ok, true);
  clock.advance(IDLE_ROOM_MS - 1);
  assert.equal(isExpired(), false);
  assert.equal(room.getPhase(), "playing");
  clock.advance(1);
  assert.equal(isExpired(), true);
});

test("idle lobby expires after 10 minutes and activity resets the timer", () => {
  const { room, host, join, clock, isExpired, messages } = setup();
  clock.advance(IDLE_ROOM_MS - 1);
  assert.equal(isExpired(), false);
  assert.equal(join("p2", "Blair").ok, true);
  clock.advance(IDLE_ROOM_MS - 1);
  assert.equal(isExpired(), false);
  clock.advance(1);
  assert.equal(isExpired(), true);
  assert.equal(room.onReconnect(host.id).ok, false);
  assert.ok(messages.some((entry) => entry.message.type === "room_ended"));
});

test("results stay until idle expiry even with connected competitors", () => {
  const { room, host, join, clock, isExpired } = setup();
  join("p2", "Blair");
  assert.equal(room.updateSettings(host.id, { roundCount: 1 }).ok, true);
  assert.equal(room.startGame(host.id).ok, true);
  assert.equal(room.submitGuess(host.id, "Don't Panic").ok, true);
  clock.advance(REVEAL_MS);
  assert.equal(room.getPhase(), "results");
  clock.advance(IDLE_ROOM_MS - 1);
  assert.equal(isExpired(), false);
  assert.equal(room.getPlayer(host.id)?.connected, true);
  clock.advance(1);
  assert.equal(isExpired(), true);
});

test("accepted incorrect guess resets idle expiry", () => {
  const { room, host, join, clock, isExpired } = setup();
  join("p2", "Blair");
  assert.equal(room.startGame(host.id).ok, true);
  clock.advance(IDLE_ROOM_MS - 1);
  assert.equal(room.submitGuess(host.id, "nope").ok, true);
  assert.equal(room.getPhase(), "playing");
  clock.advance(1);
  assert.equal(isExpired(), false);
  clock.advance(IDLE_ROOM_MS - 1);
  assert.equal(isExpired(), true);
});

test("accepted skip resets idle expiry", () => {
  const { room, host, join, clock, isExpired } = setup();
  join("p2", "Blair");
  assert.equal(room.startGame(host.id).ok, true);
  clock.advance(IDLE_ROOM_MS - 1);
  assert.equal(room.skipRound(host.id).ok, true);
  clock.advance(1);
  assert.equal(isExpired(), false);
  clock.advance(REVEAL_MS);
  clock.advance(IDLE_ROOM_MS);
  assert.equal(isExpired(), true);
});

test("rejected guess or skip does not reset idle expiry", () => {
  const { room, host, join, clock, isExpired } = setup();
  join("p2", "Blair");
  assert.equal(room.startGame(host.id).ok, true);
  clock.advance(IDLE_ROOM_MS - 1);
  assert.equal(room.submitGuess(host.id, "").ok, false);
  assert.equal(room.skipRound("p2").ok, false);
  assert.equal(isExpired(), false);
  clock.advance(1);
  assert.equal(isExpired(), true);
});

