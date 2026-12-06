import assert from "node:assert/strict";
import { test } from "node:test";
import { createFakeClock } from "./clock.js";

test("advanceNow moves wall time without running due timers", () => {
  const clock = createFakeClock(0);
  let fired = 0;
  clock.setTimeout(() => {
    fired += 1;
  }, 45_000);
  clock.advanceNow(45_000);
  assert.equal(clock.now(), 45_000);
  assert.equal(fired, 0);
  clock.runDueTimers();
  assert.equal(fired, 1);
});
