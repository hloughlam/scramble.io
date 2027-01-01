import assert from "node:assert/strict";
import { test } from "node:test";
import { parseClientMessage, parseServerMessage } from "./protocol.js";

test("room_ended is a server message", () => {
  assert.deepEqual(parseServerMessage(JSON.stringify({ type: "room_ended" })), {
    type: "room_ended",
  });
});

test("update_settings requires content mode and category id", () => {
  assert.equal(
    parseClientMessage(JSON.stringify({ type: "update_settings", roundCount: 5 })),
    null,
  );
  assert.deepEqual(
    parseClientMessage(
      JSON.stringify({
        type: "update_settings",
        roundCount: 5,
        contentMode: "category",
        categoryId: "bathroom",
      }),
    ),
    {
      type: "update_settings",
      roundCount: 5,
      contentMode: "category",
      categoryId: "bathroom",
    },
  );
  assert.deepEqual(
    parseClientMessage(
      JSON.stringify({
        type: "update_settings",
        roundCount: 3,
        contentMode: "random",
        categoryId: null,
      }),
    ),
    {
      type: "update_settings",
      roundCount: 3,
      contentMode: "random",
      categoryId: null,
    },
  );
});

test("start_game may omit settings or carry a complete lobby form", () => {
  assert.deepEqual(parseClientMessage(JSON.stringify({ type: "start_game" })), {
    type: "start_game",
  });
  assert.deepEqual(
    parseClientMessage(
      JSON.stringify({
        type: "start_game",
        roundCount: 3,
        contentMode: "category",
        categoryId: "bathroom",
      }),
    ),
    {
      type: "start_game",
      roundCount: 3,
      contentMode: "category",
      categoryId: "bathroom",
    },
  );
  assert.equal(
    parseClientMessage(JSON.stringify({ type: "start_game", roundCount: 3 })),
    null,
  );
});

test("playing snapshots keep content fields and omit the answer", () => {
  const parsed = parseServerMessage(
    JSON.stringify({
      type: "room_snapshot",
      serverNow: 1,
      you: { playerId: "p1", role: "competitor", canGuess: true },
      room: {
        code: "ABCD",
        phase: "playing",
        hostPlayerId: "p1",
        roundCount: 5,
        roundIndex: 1,
        contentMode: "category",
        categoryId: "bathroom",
        categories: [{ id: "bathroom", name: "Bathroom" }],
        players: [
          {
            playerId: "p1",
            nickname: "Ada",
            role: "competitor",
            isHost: true,
            connected: true,
            score: 0,
            roundGuess: "unused",
          },
        ],
        letters: ["T"],
        swapCount: 0,
        startedSwaps: [],
        correctTiles: [0],
      },
    }),
  );
  assert.ok(parsed);
  assert.equal(parsed.type, "room_snapshot");
  if (parsed.type !== "room_snapshot") {
    return;
  }
  assert.equal(parsed.room.contentMode, "category");
  assert.equal(parsed.room.categoryId, "bathroom");
  assert.equal(parsed.room.swapCount, 0);
  assert.deepEqual(parsed.room.startedSwaps, []);
  assert.deepEqual(parsed.room.correctTiles, [0]);
  assert.equal("homes" in parsed.room, false);
  assert.equal("answerDisplay" in parsed.room, false);
});

test("swap_started is a server message", () => {
  assert.deepEqual(
    parseServerMessage(
      JSON.stringify({ type: "swap_started", index: 1, a: 2, b: 5, serverNow: 9 }),
    ),
    { type: "swap_started", index: 1, a: 2, b: 5, serverNow: 9 },
  );
});
