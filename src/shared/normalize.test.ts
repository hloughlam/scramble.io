import assert from "node:assert/strict";
import { test } from "node:test";
import { normalizeRoomCode, parseNickname } from "./normalize.js";

test("parseNickname trims and rejects empty names", () => {
  assert.equal(parseNickname("  "), null);
  assert.equal(parseNickname(""), null);
  assert.deepEqual(parseNickname("  Ada  "), { display: "Ada", key: "ada" });
});

test("parseNickname uniqueness key is case-insensitive", () => {
  assert.equal(parseNickname("Alex")?.key, parseNickname("alex")?.key);
  assert.equal(parseNickname("Alex")?.display, "Alex");
  assert.equal(parseNickname("alex")?.display, "alex");
});

test("parseNickname rejects names longer than 32 characters", () => {
  assert.equal(parseNickname("a".repeat(33)), null);
  assert.ok(parseNickname("a".repeat(32)));
});

test("normalizeRoomCode uppercases and trims", () => {
  assert.equal(normalizeRoomCode(" abcd "), "ABCD");
});
