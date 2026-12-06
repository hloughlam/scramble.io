import assert from "node:assert/strict";
import { test } from "node:test";
import { BOARD_COLUMNS } from "./constants.js";
import {
  assignHomes,
  gridFromSlots,
  layoutAnswer,
  letterTiles,
  scrambleLetters,
} from "./layout.js";

test("layout freezes spaces and punctuation and keeps letters movable", () => {
  const board = layoutAnswer("Don't Panic");
  assert.deepEqual(
    board.letters,
    ["D", "o", "n", "t", "P", "a", "n", "i", "c"],
  );
  assert.equal(board.slots.filter((slot) => slot.type === "letter").length, 9);
  assert.deepEqual(
    board.slots.filter((slot) => slot.type === "frozen").map((slot) => slot.char),
    ["'", " "],
  );
});

test("duplicate letters are distinct instances", () => {
  const board = layoutAnswer("book");
  assert.deepEqual(board.letters, ["b", "o", "o", "k"]);
});

test("scrambleLetters permutes with a supplied random source", () => {
  const shuffled = scrambleLetters(["a", "b", "c"], () => 0);
  assert.deepEqual(shuffled, ["b", "c", "a"]);
});

test("assignHomes maps duplicate letters to distinct original indexes", () => {
  assert.deepEqual(assignHomes(["b", "o", "o", "k"], ["o", "k", "b", "o"]), [1, 3, 0, 2]);
});

test("grid wraps on spaces and never exceeds the server column cap", () => {
  const { slots } = layoutAnswer("The Quick Brown Fox");
  const grid = gridFromSlots(slots);
  assert.ok(grid.cols <= BOARD_COLUMNS);
  assert.ok(grid.rows >= 1);
  for (const cell of grid.cells) {
    assert.ok(cell.col < BOARD_COLUMNS);
  }
});

test("frozen separators stay in the grid while only letters get tiles", () => {
  const { letters, slots } = layoutAnswer("Don't Panic");
  const grid = gridFromSlots(slots);
  assert.equal(grid.cells.some((cell) => cell.type === "frozen" && cell.char === "'"), true);
  const tiles = letterTiles(slots, letters, assignHomes(letters, letters), 0);
  assert.equal(tiles.length, letters.length);
});

test("letter tiles sit at scramble cells at p=0 and homes at p=1", () => {
  const original = ["a", "b", "c"];
  const scrambled = ["c", "a", "b"];
  const { slots } = layoutAnswer("abc");
  const homes = assignHomes(original, scrambled);
  assert.deepEqual(homes, [2, 0, 1]);
  const start = letterTiles(slots, scrambled, homes, 0);
  const end = letterTiles(slots, scrambled, homes, 1);
  const mid = letterTiles(slots, scrambled, homes, 0.5);
  assert.equal(start[0]?.char, "c");
  assert.equal(start[0]?.x, 0);
  assert.equal(end[0]?.x, start[2]?.x);
  assert.equal(mid[0]?.x, (start[0]!.x + end[0]!.x) / 2);
});
