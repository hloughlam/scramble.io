import { MOTION_MS } from "./constants.js";

export function progress(
  now: number,
  motionStartedAt: number,
  solvedAt: number | null = null,
): number {
  const at = solvedAt != null && solvedAt < now ? solvedAt : now;
  const elapsed = at - motionStartedAt;
  if (elapsed <= 0) {
    return 0;
  }
  if (elapsed >= MOTION_MS) {
    return 1;
  }
  return elapsed / MOTION_MS;
}
