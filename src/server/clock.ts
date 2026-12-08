export type Clock = {
  now(): number;
  setTimeout(callback: () => void, delayMs: number): () => void;
};

export const systemClock: Clock = {
  now: () => Date.now(),
  setTimeout: (callback, delayMs) => {
    const timer = setTimeout(callback, delayMs);
    // The HTTP server keeps the process alive. Unref so idle-room
    // timers do not pin test processes after the listener closes.
    timer.unref();
    return () => {
      clearTimeout(timer);
    };
  },
};

export type FakeClock = Clock & {
  advance(ms: number): void;
  /** Move wall time forward without running due timers. */
  advanceNow(ms: number): void;
  /** Run timers whose due time is at or before now. */
  runDueTimers(): void;
};

export function createFakeClock(start = 0): FakeClock {
  let current = start;
  const timers: { at: number; callback: () => void; cancelled: boolean }[] = [];

  const runDueTimers = (): void => {
    while (true) {
      const next = timers
        .filter((timer) => !timer.cancelled && timer.at <= current)
        .sort((a, b) => a.at - b.at)[0];
      if (!next) {
        return;
      }
      next.cancelled = true;
      next.callback();
    }
  };

  return {
    now: () => current,
    setTimeout: (callback, delayMs) => {
      const timer = { at: current + delayMs, callback, cancelled: false };
      timers.push(timer);
      return () => {
        timer.cancelled = true;
      };
    },
    advanceNow: (ms) => {
      current += ms;
    },
    runDueTimers,
    advance: (ms) => {
      current += ms;
      runDueTimers();
    },
  };
}
