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

test("reconnect uses current time and does not restart at 0", () => {
  const started = 0;
  const reconnectNow = 20_000;
  assert.equal(progress(reconnectNow, started), 20_000 / MOTION_MS);
  assert.notEqual(progress(reconnectNow, started), 0);
});
