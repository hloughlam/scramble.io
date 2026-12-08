import assert from "node:assert/strict";
import { test } from "node:test";
import {
  DISCONNECT_GRACE_MS,
  IDLE_ROOM_MS,
  RETIRED_CODE_HOLD_MS,
} from "../shared/constants.js";
import type { ServerMessage } from "../shared/protocol.js";
import { createFakeClock } from "./clock.js";
import { RoomRegistry } from "./rooms.js";
import { SessionStore } from "./sessions.js";

function setup() {
  const clock = createFakeClock(1_000);
  const messages: { playerId: string; message: ServerMessage }[] = [];
  const sessions = new SessionStore();
  const rooms = new RoomRegistry({
    clock,
    sessions,
    emitTo: (playerId, message) => {
      messages.push({ playerId, message });
    },
  });
  return { clock, messages, sessions, rooms };
}

test("create issues a 4-character code, playerId, and token", () => {
  const { rooms } = setup();
  const created = rooms.create("Ada");
  assert.equal(created.ok, true);
  if (!created.ok) {
    return;
  }
  assert.equal(created.value.code.length, 4);
  assert.match(created.value.code, /^[23456789ABCDEFGHJKMNPQRTUVWXYZ]+$/);
  assert.ok(created.value.token.length > 20);
  assert.ok(created.value.playerId);
});

test("join is case-insensitive on the room code", () => {
  const { rooms } = setup();
  const created = rooms.create("Ada");
  assert.ok(created.ok);
  if (!created.ok) {
    return;
  }
  const joined = rooms.join(created.value.code.toLowerCase(), "Blair");
  assert.equal(joined.ok, true);
});

test("retired codes are held for 10 minutes", () => {
  const { rooms, clock } = setup();
  rooms.retireForTests("ABCD");
  assert.equal(rooms.codeUnavailable("ABCD"), true);
  clock.advance(RETIRED_CODE_HOLD_MS - 1);
  assert.equal(rooms.codeUnavailable("ABCD"), true);
  clock.advance(1);
  assert.equal(rooms.codeUnavailable("ABCD"), false);
});

test("lobby resume at 45s fails even if the grace timer has not fired", () => {
  const { rooms, clock, sessions } = setup();
  const created = rooms.create("Ada");
  assert.ok(created.ok);
  if (!created.ok) {
    return;
  }
  const joined = rooms.join(created.value.code, "Blair");
  assert.ok(joined.ok);
  if (!joined.ok) {
    return;
  }
  const token = joined.value.token;
  const oldId = joined.value.playerId;
  rooms.disconnect(oldId);
  clock.advanceNow(DISCONNECT_GRACE_MS);
  const late = rooms.resume(token);
  assert.equal(late.ok, false);
  if (!late.ok) {
    assert.equal(late.code, "resume_failed");
  }
  assert.equal(sessions.lookup(token), undefined);
  clock.runDueTimers();
  assert.equal(sessions.lookup(token), undefined);
  const again = rooms.join(created.value.code, "Blair");
  assert.equal(again.ok, true);
  if (again.ok) {
    assert.notEqual(again.value.playerId, oldId);
  }
});

test("lobby late resume after 45s fails and join creates a new player", () => {
  const { rooms, clock, sessions } = setup();
  const created = rooms.create("Ada");
  assert.ok(created.ok);
  if (!created.ok) {
    return;
  }
  const joined = rooms.join(created.value.code, "Blair");
  assert.ok(joined.ok);
  if (!joined.ok) {
    return;
  }
  const token = joined.value.token;
  const oldId = joined.value.playerId;
  rooms.disconnect(oldId);
  clock.advance(DISCONNECT_GRACE_MS);
  const late = rooms.resume(token);
  assert.equal(late.ok, false);
  if (!late.ok) {
    assert.equal(late.code, "resume_failed");
  }
  assert.equal(sessions.lookup(token), undefined);
  const again = rooms.join(created.value.code, "Blair");
  assert.equal(again.ok, true);
  if (again.ok) {
    assert.notEqual(again.value.playerId, oldId);
  }
});

test("playing spectator resume at 45s fails even if the grace timer has not fired", () => {
  const { rooms, clock, sessions } = setup();
  const created = rooms.create("Ada");
  assert.ok(created.ok);
  if (!created.ok) {
    return;
  }
  const joined = rooms.join(created.value.code, "Blair");
  assert.ok(joined.ok);
  if (!joined.ok) {
    return;
  }
  assert.equal(created.value.room.startGame(created.value.playerId).ok, true);
  const spectator = rooms.join(created.value.code, "Spec");
  assert.ok(spectator.ok);
  if (!spectator.ok) {
    return;
  }
  const token = spectator.value.token;
  const oldId = spectator.value.playerId;
  rooms.disconnect(oldId);
  clock.advanceNow(DISCONNECT_GRACE_MS);
  const late = rooms.resume(token);
  assert.equal(late.ok, false);
  if (!late.ok) {
    assert.equal(late.code, "resume_failed");
  }
  assert.equal(sessions.lookup(token), undefined);
  clock.runDueTimers();
  assert.equal(sessions.lookup(token), undefined);
  const again = rooms.join(created.value.code, "Spec");
  assert.equal(again.ok, true);
  if (again.ok) {
    assert.notEqual(again.value.playerId, oldId);
    assert.equal(again.value.room.getPlayer(again.value.playerId)?.role, "spectator");
  }
});

test("playing spectator token is revoked after grace and cannot reclaim", () => {
  const { rooms, clock, sessions } = setup();
  const created = rooms.create("Ada");
  assert.ok(created.ok);
  if (!created.ok) {
    return;
  }
  const joined = rooms.join(created.value.code, "Blair");
  assert.ok(joined.ok);
  if (!joined.ok) {
    return;
  }
  assert.equal(created.value.room.startGame(created.value.playerId).ok, true);
  const spectator = rooms.join(created.value.code, "Spec");
  assert.ok(spectator.ok);
  if (!spectator.ok) {
    return;
  }
  const token = spectator.value.token;
  const oldId = spectator.value.playerId;
  rooms.disconnect(oldId);
  clock.advance(DISCONNECT_GRACE_MS - 1);
  const withinGrace = rooms.resume(token);
  assert.equal(withinGrace.ok, true);
  rooms.disconnect(oldId);
  clock.advance(DISCONNECT_GRACE_MS);
  assert.equal(sessions.lookup(token), undefined);
  const late = rooms.resume(token);
  assert.equal(late.ok, false);
  if (!late.ok) {
    assert.equal(late.code, "resume_failed");
  }
  const again = rooms.join(created.value.code, "Spec");
  assert.equal(again.ok, true);
  if (again.ok) {
    assert.notEqual(again.value.playerId, oldId);
    assert.equal(again.value.room.getPlayer(again.value.playerId)?.role, "spectator");
  }
});

test("active late resume at 45s restores the same playerId even if the grace timer has not fired", () => {
  const { rooms, clock } = setup();
  const created = rooms.create("Ada");
  assert.ok(created.ok);
  if (!created.ok) {
    return;
  }
  const joined = rooms.join(created.value.code, "Blair");
  assert.ok(joined.ok);
  if (!joined.ok) {
    return;
  }
  assert.equal(created.value.room.startGame(created.value.playerId).ok, true);
  rooms.disconnect(joined.value.playerId);
  clock.advanceNow(DISCONNECT_GRACE_MS);
  const late = rooms.resume(joined.value.token);
  assert.equal(late.ok, true);
  if (late.ok) {
    assert.equal(late.value.playerId, joined.value.playerId);
  }
  clock.runDueTimers();
  assert.ok(created.value.room.getPlayer(joined.value.playerId));
  assert.equal(created.value.room.getPlayer(joined.value.playerId)?.connected, true);
});

test("active late resume after 45s restores the same playerId", () => {
  const { rooms, clock } = setup();
  const created = rooms.create("Ada");
  assert.ok(created.ok);
  if (!created.ok) {
    return;
  }
  const joined = rooms.join(created.value.code, "Blair");
  assert.ok(joined.ok);
  if (!joined.ok) {
    return;
  }
  assert.equal(created.value.room.startGame(created.value.playerId).ok, true);
  rooms.disconnect(joined.value.playerId);
  clock.advance(DISCONNECT_GRACE_MS);
  const late = rooms.resume(joined.value.token);
  assert.equal(late.ok, true);
  if (late.ok) {
    assert.equal(late.value.playerId, joined.value.playerId);
  }
});

test("boot catalog is exposed on new rooms", () => {
  const { rooms } = setup();
  const created = rooms.create("Ada");
  assert.ok(created.ok);
  if (!created.ok) {
    return;
  }
  const snapshot = created.value.room.snapshotFor(created.value.playerId);
  assert.ok(snapshot);
  assert.equal(snapshot.room.contentMode, "random");
  assert.equal(snapshot.room.categoryId, null);
  assert.deepEqual(
    snapshot.room.categories.map((category) => category.name),
    ["Phrases", "Bathroom", "Kitchen"],
  );
});

test("idle expiry retires the code for 10 minutes", () => {
  const { rooms, clock } = setup();
  const created = rooms.create("Ada");
  assert.ok(created.ok);
  if (!created.ok) {
    return;
  }
  const { code, token } = created.value;
  clock.advance(IDLE_ROOM_MS);
  const late = rooms.resume(token);
  assert.equal(late.ok, false);
  if (!late.ok) {
    assert.equal(late.code, "resume_failed");
  }
  assert.equal(rooms.codeUnavailable(code), true);
  clock.advance(RETIRED_CODE_HOLD_MS - 1);
  assert.equal(rooms.codeUnavailable(code), true);
  clock.advance(1);
  assert.equal(rooms.codeUnavailable(code), false);
});
