import assert from "node:assert/strict";
import { test } from "node:test";
import { MOTION_MS } from "./constants.js";
import {
  assignHomes,
  cellPosition,
  gridFromSlots,
  layoutAnswer,
  wordLetterCounts,
} from "./layout.js";
import {
  applySwaps,
  identityOccupant,
  letterTiles,
  swapClock,
  swapMoveMs,
  swapPeriodMs,
  swapSequence,
} from "./swaps.js";

const GAME = {
  original: ["g", "a", "m", "e"],
  scrambled: ["e", "m", "a", "g"],
};

function gameHomes(): number[] {
  return assignHomes(GAME.original, GAME.scrambled);
}

function charsAtCells(letters: string[], occupant: number[]): string {
  return occupant.map((tileId) => letters[tileId] ?? "").join("");
}

function tileKey(
  tile: { id: number; x: number; y: number; char: string },
): string {
  return `${tile.id}:${tile.char}:${tile.x}:${tile.y}`;
}

test("a known scramble produces a deterministic pairwise swap sequence", () => {
  const homes = gameHomes();
  assert.deepEqual(homes, [3, 2, 1, 0]);
  const first = swapSequence(homes);
  const second = swapSequence(homes);
  assert.deepEqual(first, [
    { a: 0, b: 3 },
    { a: 1, b: 2 },
  ]);
  assert.deepEqual(second, first);
});

test("applying the complete sequence produces the target arrangement", () => {
  const homes = gameHomes();
  const occupant = applySwaps(identityOccupant(GAME.scrambled.length), swapSequence(homes));
  assert.equal(charsAtCells(GAME.scrambled, occupant), "game");
  for (const [cell, tileId] of occupant.entries()) {
    assert.equal(homes[tileId!], cell);
  }
});

test("duplicate letters stay distinct tiles through swaps", () => {
  const original = ["b", "o", "o", "k"];
  const scrambled = ["o", "k", "b", "o"];
  const homes = assignHomes(original, scrambled);
  assert.deepEqual(homes, [1, 3, 0, 2]);
  assert.equal(new Set(homes).size, homes.length);
  const occupant = applySwaps(identityOccupant(4), swapSequence(homes));
  assert.equal(charsAtCells(scrambled, occupant), "book");
  assert.deepEqual(
    occupant.map((tileId) => homes[tileId!]),
    [0, 1, 2, 3],
  );
});

test("only two tiles move during an individual swap", () => {
  const { slots } = layoutAnswer("game");
  const homes = gameHomes();
  const swaps = swapSequence(homes);
  const period = swapPeriodMs(swaps.length);
  const moveMs = swapMoveMs(swaps.length);
  const start = 1_000;
  for (let index = 0; index < swaps.length; index += 1) {
    const swapStart = start + index * period;
    const before = letterTiles(slots, GAME.scrambled, homes, swapStart, start);
    const mid = letterTiles(
      slots,
      GAME.scrambled,
      homes,
      swapStart + moveMs / 2,
      start,
    );
    const moved = mid.filter((tile, tileIndex) => {
      const origin = before[tileIndex]!;
      return origin.x !== tile.x || origin.y !== tile.y;
    });
    assert.equal(moved.length, 2);
    assert.equal(moved.every((tile) => tile.moving), true);
    const still = mid.filter((tile, tileIndex) => {
      const origin = before[tileIndex]!;
      return origin.x === tile.x && origin.y === tile.y;
    });
    assert.equal(still.length, GAME.scrambled.length - 2);
    assert.equal(still.every((tile) => tile.moving !== true), true);
  }
});

test("no two swaps overlap in time", () => {
  const homes = gameHomes();
  const swaps = swapSequence(homes);
  const samples = 300;
  let previous: number | null = null;
  for (let i = 0; i < samples; i += 1) {
    const elapsed = (i / (samples - 1)) * MOTION_MS;
    const clock = swapClock(elapsed, swaps.length);
    if (clock.active) {
      assert.equal(clock.completed, clock.active.index);
      if (previous !== null) {
        assert.ok(clock.active.index === previous || clock.active.index === previous + 1);
      }
      previous = clock.active.index;
    } else if (clock.completed > 0 && clock.completed < swaps.length) {
      previous = clock.completed - 1;
    }
  }
  const period = swapPeriodMs(swaps.length);
  const moveMs = swapMoveMs(swaps.length);
  for (let index = 0; index < swaps.length - 1; index += 1) {
    const thisMoveEnd = index * period + moveMs;
    const nextMoveStart = (index + 1) * period;
    assert.ok(thisMoveEnd <= nextMoveStart);
  }
});

test("the sequence fits inside the 30-second motion window", () => {
  const homes = assignHomes(
    [..."thequickfox"],
    ["x", "f", "o", "k", "c", "i", "u", "q", "e", "h", "t"],
  );
  const swaps = swapSequence(homes);
  assert.ok(swaps.length > 0);
  const lastStart = (swaps.length - 1) * swapPeriodMs(swaps.length);
  const lastMoveEnd = lastStart + swapMoveMs(swaps.length);
  assert.ok(lastStart >= 0);
  assert.ok(lastMoveEnd <= MOTION_MS);
  const done = swapClock(MOTION_MS, swaps.length);
  assert.equal(done.completed, swaps.length);
  assert.equal(done.active, null);
});

test("spaces and punctuation never move", () => {
  const { letters, slots } = layoutAnswer("Don't Panic");
  const scrambled = ["c", "i", "n", "a", "P", "t", "n", "o", "D"];
  const homes = assignHomes(letters, scrambled);
  const grid = gridFromSlots(slots);
  const frozen = grid.cells.filter((cell) => cell.type === "frozen");
  assert.ok(frozen.some((cell) => cell.char === "'"));
  assert.ok(frozen.some((cell) => cell.char === " "));
  const start = 5_000;
  for (const elapsed of [0, 4_000, 12_000, 29_000, MOTION_MS]) {
    const tiles = letterTiles(slots, scrambled, homes, start + elapsed, start);
    const frozenPoints = new Set(
      frozen.map((cell) => {
        const point = cellPosition(cell.row, cell.col);
        return `${point.x}:${point.y}`;
      }),
    );
    const restTiles = tiles.filter((tile) => tile.moving !== true);
    for (const tile of restTiles) {
      assert.equal(frozenPoints.has(`${tile.x}:${tile.y}`), false);
    }
    const letterPoints = new Set(
      grid.cells
        .filter((cell) => cell.type === "letter")
        .map((cell) => {
          const point = cellPosition(cell.row, cell.col);
          return `${point.x}:${point.y}`;
        }),
    );
    for (const tile of restTiles) {
      assert.equal(letterPoints.has(`${tile.x}:${tile.y}`), true);
    }
  }
});

test("phrase word lengths and boundaries stay fixed throughout the animation", () => {
  const { letters, slots } = layoutAnswer("the quick fox");
  assert.deepEqual(wordLetterCounts(slots), [3, 5, 3]);
  const scrambled = ["x", "o", "f", "k", "c", "i", "u", "q", "e", "h", "t"];
  const homes = assignHomes(letters, scrambled);
  const grid = gridFromSlots(slots);
  const frozen = grid.cells
    .filter((cell) => cell.type === "frozen")
    .map((cell) => `${cell.slotIndex}:${cell.row}:${cell.col}:${cell.char}`);
  const letterCells = grid.cells.filter((cell) => cell.type === "letter");
  const start = 0;
  for (const elapsed of [0, 1_000, 8_000, 16_000, MOTION_MS]) {
    assert.deepEqual(wordLetterCounts(slots), [3, 5, 3]);
    const later = gridFromSlots(slots);
    assert.deepEqual(
      later.cells
        .filter((cell) => cell.type === "frozen")
        .map((cell) => `${cell.slotIndex}:${cell.row}:${cell.col}:${cell.char}`),
      frozen,
    );
    const tiles = letterTiles(slots, scrambled, homes, start + elapsed, start);
    assert.equal(tiles.length, 11);
    for (const tile of tiles) {
      if (tile.moving) {
        continue;
      }
      const onLetter = letterCells.some((cell) => {
        const point = cellPosition(cell.row, cell.col);
        return point.x === tile.x && point.y === tile.y;
      });
      assert.equal(onLetter, true);
    }
  }
});

test("reconnect at an arbitrary point matches the time-derived arrangement", () => {
  const { slots } = layoutAnswer("game");
  const homes = gameHomes();
  const start = 2_000;
  const swaps = swapSequence(homes);
  const reconnectNow = start + swapPeriodMs(swaps.length) - 1;
  const live = letterTiles(slots, GAME.scrambled, homes, reconnectNow, start);
  const reconnected = letterTiles(slots, GAME.scrambled, homes, reconnectNow, start);
  assert.deepEqual(live.map(tileKey), reconnected.map(tileKey));
  const origin = letterTiles(slots, GAME.scrambled, homes, start, start);
  assert.notDeepEqual(live.map(tileKey), origin.map(tileKey));
  const clock = swapClock(reconnectNow - start, swaps.length);
  assert.equal(clock.completed, 1);
  assert.equal(clock.active, null);
  const visual = [...live]
    .sort((left, right) => left.x - right.x)
    .map((tile) => tile.char)
    .join("");
  assert.equal(visual, "gmae");
});

test("reveal immediately displays the solved arrangement and freezes it", () => {
  const { slots } = layoutAnswer("game");
  const homes = gameHomes();
  const start = 4_000;
  const solvedAt = start + 6_000;
  const mid = letterTiles(slots, GAME.scrambled, homes, solvedAt, start, null);
  const revealed = letterTiles(slots, GAME.scrambled, homes, solvedAt, start, solvedAt);
  const later = letterTiles(
    slots,
    GAME.scrambled,
    homes,
    solvedAt + 2_500,
    start,
    solvedAt,
  );
  const finished = letterTiles(
    slots,
    GAME.scrambled,
    homes,
    start + MOTION_MS,
    start,
    null,
  );
  assert.deepEqual(revealed.map(tileKey), finished.map(tileKey));
  assert.deepEqual(later.map(tileKey), revealed.map(tileKey));
  assert.notDeepEqual(revealed.map(tileKey), mid.map(tileKey));
  assert.equal(
    revealed.map((tile) => tile.char).join(""),
    "emag",
  );
  const occupant = applySwaps(identityOccupant(4), swapSequence(homes));
  const revealedOrder = occupant.map((tileId) => {
    const tile = revealed.find((entry) => entry.id === tileId);
    return tile?.char;
  });
  assert.deepEqual(revealedOrder, ["g", "a", "m", "e"]);
  assert.equal(revealed.every((tile) => tile.moving !== true), true);
});
