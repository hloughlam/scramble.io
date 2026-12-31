import assert from "node:assert/strict";
import { test } from "node:test";
import { MAX_SWAP_PERIOD_MS, MOTION_MS } from "./constants.js";
import {
  assignHomes,
  cellPosition,
  gridFromSlots,
  layoutAnswer,
  scrambleRound,
  wordLetterCounts,
} from "./layout.js";
import {
  applySwaps,
  boardSeed,
  disjointPairs,
  identityOccupant,
  letterTiles,
  letterTilesFromMotion,
  mulberry32,
  swapClock,
  swapMoveMs,
  swapPeriodMs,
  swapSequence,
  type Swap,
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

function usedIndexes(swaps: readonly Swap[]): number[] {
  return swaps.flatMap((swap) => [swap.a, swap.b]);
}

function fixture(answer: string, seed = 7) {
  const { letters, slots } = layoutAnswer(answer);
  const scrambled = scrambleRound(letters, mulberry32(seed));
  return { original: letters, scrambled: scrambled.letters, homes: scrambled.homes, slots };
}

test("scramble generation uses non-overlapping pairwise swaps", () => {
  const { original, scrambled, homes } = fixture("the quick fox");
  const pairs = disjointPairs(homes);
  const restored = applySwaps(
    scrambled.map((_, index) => index),
    pairs,
  );
  assert.equal(charsAtCells(scrambled, restored), original.join(""));
  const applied = [...original];
  for (const swap of pairs) {
    const left = applied[swap.a]!;
    applied[swap.a] = applied[swap.b]!;
    applied[swap.b] = left;
  }
  assert.deepEqual(applied, scrambled);
});

test("no letter participates in more than one swap", () => {
  const { homes } = fixture("Hold Your Horses", 11);
  const swaps = disjointPairs(homes);
  const indexes = usedIndexes(swaps);
  assert.equal(indexes.length, new Set(indexes).size);
  for (const swap of swaps) {
    assert.notEqual(swap.a, swap.b);
  }
});

test("reversing the swaps restores the exact answer", () => {
  const { original, scrambled, homes } = fixture("Don't Panic");
  const pairs = disjointPairs(homes);
  const occupant = applySwaps(identityOccupant(scrambled.length), pairs);
  assert.equal(charsAtCells(scrambled, occupant), original.join(""));
  const twice = applySwaps(occupant, pairs);
  assert.deepEqual(twice, identityOccupant(scrambled.length));
});

test("swap order is randomized but deterministic for all clients", () => {
  const homes = gameHomes();
  const pairs = disjointPairs(homes);
  assert.deepEqual(pairs, [
    { a: 0, b: 3 },
    { a: 1, b: 2 },
  ]);
  const seed = boardSeed(GAME.scrambled, homes, 4_000);
  assert.deepEqual(swapSequence(homes, seed), swapSequence(homes, seed));
  const orders = new Set(
    [1, 2, 3, 5, 8, 13, 21, 34, 55].map((value) =>
      JSON.stringify(swapSequence(homes, value)),
    ),
  );
  assert.ok(orders.size > 1);
  for (const order of orders) {
    assert.deepEqual(
      JSON.parse(order).sort((left: Swap, right: Swap) => left.a - right.a),
      pairs,
    );
  }
});

test("only the current pair moves during a swap", () => {
  const { slots } = layoutAnswer("game");
  const homes = gameHomes();
  const start = 1_000;
  const swaps = swapSequence(homes, boardSeed(GAME.scrambled, homes, start));
  const period = swapPeriodMs(swaps.length);
  const moveMs = swapMoveMs(swaps.length);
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
    assert.equal(moved.every((tile) => tile.correct !== true), true);
  }
});

test("completed letters turn green and remain green", () => {
  const { slots } = layoutAnswer("game");
  const homes = gameHomes();
  const start = 0;
  const seed = boardSeed(GAME.scrambled, homes, start);
  const swaps = swapSequence(homes, seed);
  const firstDoneAt = start + swapMoveMs(swaps.length) + 1;
  const afterFirst = letterTiles(slots, GAME.scrambled, homes, firstDoneAt, start);
  const first = swaps[0]!;
  const occupant = applySwaps(identityOccupant(4), [first]);
  const tileA = afterFirst.find((tile) => tile.id === occupant[first.a]);
  const tileB = afterFirst.find((tile) => tile.id === occupant[first.b]);
  assert.equal(tileA?.correct, true);
  assert.equal(tileB?.correct, true);
  const later = letterTiles(
    slots,
    GAME.scrambled,
    homes,
    start + swapPeriodMs(swaps.length) + swapMoveMs(swaps.length) / 2,
    start,
  );
  assert.equal(later.find((tile) => tile.id === tileA?.id)?.correct, true);
  assert.equal(later.find((tile) => tile.id === tileB?.id)?.correct, true);
});

test("letters initially in their correct positions are green immediately", () => {
  const { letters, slots } = layoutAnswer("game");
  const homes = assignHomes(letters, letters);
  const tiles = letterTiles(slots, letters, homes, 0, 0);
  assert.equal(disjointPairs(homes).length, 0);
  assert.equal(tiles.every((tile) => tile.correct === true), true);
  assert.equal(tiles.every((tile) => tile.moving !== true), true);
});

test("duplicate letters retain distinct identities", () => {
  const { original, scrambled, homes } = fixture("book", 3);
  assert.equal(homes.length, 4);
  assert.equal(new Set(homes).size, homes.length);
  const swaps = disjointPairs(homes);
  assert.equal(usedIndexes(swaps).length, new Set(usedIndexes(swaps)).size);
  const occupant = applySwaps(identityOccupant(4), swaps);
  assert.equal(charsAtCells(scrambled, occupant), original.join(""));
});

test("spaces and punctuation never move", () => {
  const { original, scrambled, homes, slots } = fixture("Don't Panic");
  assert.deepEqual(original, layoutAnswer("Don't Panic").letters);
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
  }
});

test("phrase word lengths and boundaries stay fixed throughout the animation", () => {
  const { scrambled, homes, slots } = fixture("the quick fox", 9);
  assert.deepEqual(wordLetterCounts(slots), [3, 5, 3]);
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

test("short sequences cap each swap instead of stretching across 30s", () => {
  assert.equal(MOTION_MS, 30_000);
  assert.equal(MAX_SWAP_PERIOD_MS, 4_000);
  assert.equal(swapPeriodMs(1), MAX_SWAP_PERIOD_MS);
  assert.equal(swapPeriodMs(2), MAX_SWAP_PERIOD_MS);
  assert.equal(swapMoveMs(1), 3_000);
  assert.ok(swapPeriodMs(2) < MOTION_MS / 2);
  assert.equal(swapPeriodMs(20), MOTION_MS / 20);
  assert.deepEqual(swapClock(MAX_SWAP_PERIOD_MS * 2, 2), {
    completed: 2,
    active: null,
  });
  assert.deepEqual(swapClock(10_000, 2), { completed: 2, active: null });
});

test("the sequence fits inside the 30-second motion window", () => {
  const { homes } = fixture("the quick brown fox", 4);
  const swaps = disjointPairs(homes);
  assert.ok(swaps.length > 0);
  const lastMoveEnd =
    (swaps.length - 1) * swapPeriodMs(swaps.length) + swapMoveMs(swaps.length);
  assert.ok(lastMoveEnd <= MOTION_MS);
  const done = swapClock(MOTION_MS, swaps.length);
  assert.equal(done.completed, swaps.length);
  assert.equal(done.active, null);
});

test("reconnect at an arbitrary timestamp produces the correct board state", () => {
  const { slots } = layoutAnswer("game");
  const homes = gameHomes();
  const start = 2_000;
  const seed = boardSeed(GAME.scrambled, homes, start);
  const swaps = swapSequence(homes, seed);
  const reconnectNow = start + swapPeriodMs(swaps.length) - 1;
  const live = letterTiles(slots, GAME.scrambled, homes, reconnectNow, start);
  const reconnected = letterTiles(slots, GAME.scrambled, homes, reconnectNow, start);
  assert.deepEqual(live.map(tileKey), reconnected.map(tileKey));
  const origin = letterTiles(slots, GAME.scrambled, homes, start, start);
  assert.notDeepEqual(live.map(tileKey), origin.map(tileKey));
  const clock = swapClock(reconnectNow - start, swaps.length);
  assert.equal(clock.completed, 1);
  assert.equal(clock.active, null);
  const expected = charsAtCells(
    GAME.scrambled,
    applySwaps(identityOccupant(4), swaps.slice(0, 1)),
  );
  const visual = [...live]
    .sort((left, right) => left.x - right.x)
    .map((tile) => tile.char)
    .join("");
  assert.equal(visual, expected);
});

test("a reveal immediately solves and freezes the entire board", () => {
  const { slots } = layoutAnswer("game");
  const homes = gameHomes();
  const start = 4_000;
  const solvedAt = start + 1_000;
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
  assert.equal(revealed.every((tile) => tile.correct === true), true);
  assert.equal(revealed.every((tile) => tile.moving !== true), true);
  const occupant = applySwaps(
    identityOccupant(4),
    swapSequence(homes, boardSeed(GAME.scrambled, homes, start)),
  );
  const revealedOrder = occupant.map((tileId) => {
    const tile = revealed.find((entry) => entry.id === tileId);
    return tile?.char;
  });
  assert.deepEqual(revealedOrder, ["g", "a", "m", "e"]);
});

test("a late swap animates from its starting tiles and finishes on schedule", () => {
  const { slots } = layoutAnswer("ab");
  const swaps: Swap[] = [{ a: 0, b: 1 }];
  const start = 0;
  const moveMs = swapMoveMs(1);
  const receivedAt = start + moveMs / 2;
  const atArrival = letterTilesFromMotion({
    slots,
    letters: ["b", "a"],
    swapCount: 1,
    startedSwaps: swaps,
    correctTiles: [],
    now: receivedAt,
    motionStartedAt: start,
    receivedAt: new Map([[0, receivedAt]]),
  });
  const origin = letterTilesFromMotion({
    slots,
    letters: ["b", "a"],
    swapCount: 1,
    startedSwaps: [],
    correctTiles: [],
    now: receivedAt,
    motionStartedAt: start,
  });
  assert.deepEqual(atArrival.map(tileKey), origin.map(tileKey));
  assert.equal(atArrival.every((tile) => tile.moving !== true), true);

  const done = letterTilesFromMotion({
    slots,
    letters: ["b", "a"],
    swapCount: 1,
    startedSwaps: swaps,
    correctTiles: [],
    now: start + moveMs,
    motionStartedAt: start,
    receivedAt: new Map([[0, receivedAt]]),
  });
  const scheduled = letterTilesFromMotion({
    slots,
    letters: ["b", "a"],
    swapCount: 1,
    startedSwaps: swaps,
    correctTiles: [],
    now: start + moveMs,
    motionStartedAt: start,
  });
  assert.deepEqual(done.map(tileKey), scheduled.map(tileKey));
  assert.equal(done.every((tile) => tile.moving !== true), true);
  assert.notDeepEqual(done.map(tileKey), atArrival.map(tileKey));
});

test("moving letters are not green until the swap completes", () => {
  const { slots } = layoutAnswer("game");
  const homes = gameHomes();
  const start = 0;
  const swaps = swapSequence(homes, boardSeed(GAME.scrambled, homes, start));
  const mid = letterTiles(
    slots,
    GAME.scrambled,
    homes,
    start + swapMoveMs(swaps.length) / 2,
    start,
  );
  const moving = mid.filter((tile) => tile.moving);
  assert.equal(moving.length, 2);
  assert.equal(moving.every((tile) => tile.correct !== true), true);
});
