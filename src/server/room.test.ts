import assert from "node:assert/strict";
import { test } from "node:test";
import { DISCONNECT_GRACE_MS } from "../shared/constants.js";
import type { ServerMessage } from "../shared/protocol.js";
import { createFakeClock } from "./clock.js";
import { createHostPlayer, Room } from "./room.js";

function setup(nickname = "Ada") {
  const clock = createFakeClock(10_000);
  const messages: { playerId: string; message: ServerMessage }[] = [];
  const removed: string[] = [];
  let expired = false;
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
  assert.equal(room.updateSettings(host.id, 7).ok, true);
  assert.equal(room.snapshotFor(host.id)?.room.roundCount, 7);
  const bad = room.updateSettings(host.id, 21);
  assert.equal(bad.ok, false);
  join("p2", "Blair");
  assert.equal(room.startGame(host.id).ok, true);
  const locked = room.updateSettings(host.id, 3);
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

test("playing snapshot has no answer field", () => {
  const { room, host, join } = setup();
  join("p2", "Blair");
  room.startGame(host.id);
  const snapshot = room.snapshotFor(host.id);
  assert.ok(snapshot);
  assert.equal("answer" in snapshot.room, false);
  assert.equal("answerDisplay" in snapshot.room, false);
});
