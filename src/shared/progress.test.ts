import assert from "node:assert/strict";
import { test } from "node:test";
import { MOTION_MS } from "./constants.js";
import { progress } from "./progress.js";

test("progress is 0 at motion start and 1 at 30s", () => {
  assert.equal(progress(10_000, 10_000), 0);
  assert.equal(progress(10_000 + MOTION_MS / 2, 10_000), 0.5);
  assert.equal(progress(10_000 + MOTION_MS, 10_000), 1);
  assert.equal(progress(10_000 + MOTION_MS + 5_000, 10_000), 1);
});

test("solve snap freezes progress at solvedAt", () => {
  const started = 10_000;
  const solvedAt = started + 10_000;
  const frozen = progress(started + 25_000, started, solvedAt);
  assert.equal(frozen, progress(solvedAt, started));
  assert.equal(frozen, 10_000 / MOTION_MS);
});

test("reconnect uses current time and does not restart at 0", () => {
  const started = 0;
  const reconnectNow = 20_000;
  assert.equal(progress(reconnectNow, started), 20_000 / MOTION_MS);
  assert.notEqual(progress(reconnectNow, started), 0);
});
