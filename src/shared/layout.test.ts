import assert from "node:assert/strict";
import { test } from "node:test";
import { layoutAnswer, scrambleLetters } from "./layout.js";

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
