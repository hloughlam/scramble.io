import assert from "node:assert/strict";
import { test } from "node:test";
import { BOARD_COLUMNS, MOTION_MS } from "./constants.js";
import {
  assignHomes,
  displayBoardText,
  gridFromSlots,
  layoutAnswer,
  scrambleLetters,
  wordLetterCounts,
} from "./layout.js";
import { letterTiles } from "./swaps.js";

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

test("displayBoardText uppercases letters and leaves matching data unchanged", () => {
  const board = layoutAnswer("Don't Panic");
  assert.deepEqual(
    board.letters,
    ["D", "o", "n", "t", "P", "a", "n", "i", "c"],
  );
  assert.equal(displayBoardText("o"), "O");
  assert.equal(displayBoardText("Don't Panic"), "DON'T PANIC");
  assert.equal(displayBoardText("café"), "CAFÉ");
});

test("scrambleLetters applies disjoint pairwise swaps from a supplied random source", () => {
  const shuffled = scrambleLetters(["a", "b", "c"], () => 0);
  assert.deepEqual(shuffled, ["a", "c", "b"]);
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
  const tiles = letterTiles(slots, letters, assignHomes(letters, letters), 0, 0);
  assert.equal(tiles.length, letters.length);
});

test("letter tiles sit at scramble cells at t=0 and homes after the motion window", () => {
  const original = ["g", "a", "m", "e"];
  const scrambled = ["e", "m", "a", "g"];
  const { slots } = layoutAnswer("game");
  const homes = assignHomes(original, scrambled);
  const start = letterTiles(slots, scrambled, homes, 0, 0);
  const end = letterTiles(slots, scrambled, homes, MOTION_MS, 0);
  assert.equal(start.map((tile) => tile.char).join(""), "emag");
  assert.equal(start[0]?.x, 0);
  assert.equal(end[0]?.x, start[3]?.x);
  assert.equal(end[3]?.x, start[0]?.x);
});

test("the quick fox keeps three words of lengths 3, 5, and 3", () => {
  const { slots } = layoutAnswer("the quick fox");
  assert.deepEqual(wordLetterCounts(slots), [3, 5, 3]);
  const grid = gridFromSlots(slots);
  const spaces = grid.cells.filter((cell) => cell.type === "frozen" && cell.char === " ");
  assert.equal(spaces.length, 2);
});
