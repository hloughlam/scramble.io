export type Clock = {
  now(): number;
  setTimeout(callback: () => void, delayMs: number): () => void;
};

export const systemClock: Clock = {
  now: () => Date.now(),
  setTimeout: (callback, delayMs) => {
    const timer = setTimeout(callback, delayMs);
    return () => {
      clearTimeout(timer);
    };
  },
};

export type FakeClock = Clock & {
  advance(ms: number): void;
};

export function createFakeClock(start = 0): FakeClock {
  let current = start;
  const timers: { at: number; callback: () => void; cancelled: boolean }[] = [];

  return {
    now: () => current,
    setTimeout: (callback, delayMs) => {
      const timer = { at: current + delayMs, callback, cancelled: false };
      timers.push(timer);
      return () => {
        timer.cancelled = true;
      };
    },
    advance: (ms) => {
      current += ms;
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
    },
  };
}
