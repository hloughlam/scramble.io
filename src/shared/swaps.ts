import { MAX_SWAP_PERIOD_MS, MOTION_MS, SWAP_MOVE_RATIO } from "./constants.js";
import {
  cellPosition,
  gridFromSlots,
  type BoardSlot,
  type LetterTile,
} from "./layout.js";

export type Swap = {
  a: number;
  b: number;
};

export type SwapClock = {
  completed: number;
  active: { index: number; t: number } | null;
};

export function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function boardSeed(
  letters: string[],
  homes: number[],
  motionStartedAt: number,
): number {
  const text = `${letters.join("\0")}|${homes.join(",")}|${motionStartedAt}`;
  let hash = 2166136261;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

export function disjointPairs(homes: number[]): Swap[] {
  const pairs: Swap[] = [];
  const seen = homes.map(() => false);
  for (let i = 0; i < homes.length; i += 1) {
    if (seen[i]) {
      continue;
    }
    const j = homes[i] ?? i;
    seen[i] = true;
    if (j < 0 || j >= homes.length) {
      continue;
    }
    seen[j] = true;
    if (i === j || (homes[j] ?? j) !== i) {
      continue;
    }
    pairs.push({ a: Math.min(i, j), b: Math.max(i, j) });
  }
  return pairs;
}

export function shuffleSwaps(swaps: readonly Swap[], random: () => number): Swap[] {
  const copy = [...swaps];
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    const current = copy[i]!;
    copy[i] = copy[j]!;
    copy[j] = current;
  }
  return copy;
}

export function swapSequence(homes: number[], seed = 1): Swap[] {
  return shuffleSwaps(disjointPairs(homes), mulberry32(seed));
}

export function applySwaps(occupant: number[], swaps: readonly Swap[]): number[] {
  const next = [...occupant];
  for (const swap of swaps) {
    const left = next[swap.a];
    const right = next[swap.b];
    if (left === undefined || right === undefined) {
      continue;
    }
    next[swap.a] = right;
    next[swap.b] = left;
  }
  return next;
}

export function identityOccupant(count: number): number[] {
  return Array.from({ length: count }, (_, index) => index);
}

export function easeInOutCubic(t: number): number {
  const x = t < 0 ? 0 : t > 1 ? 1 : t;
  return x < 0.5 ? 4 * x * x * x : 1 - (-2 * x + 2) ** 3 / 2;
}

export function swapPeriodMs(swapCount: number): number {
  if (swapCount <= 0) {
    return MOTION_MS;
  }
  return Math.min(MOTION_MS / swapCount, MAX_SWAP_PERIOD_MS);
}

export function swapMoveMs(swapCount: number): number {
  return swapPeriodMs(swapCount) * SWAP_MOVE_RATIO;
}

export function swapClock(elapsedMs: number, swapCount: number): SwapClock {
  if (swapCount <= 0 || elapsedMs <= 0) {
    return { completed: 0, active: null };
  }
  const period = swapPeriodMs(swapCount);
  const span = period * swapCount;
  if (elapsedMs >= MOTION_MS || elapsedMs >= span) {
    return { completed: swapCount, active: null };
  }
  const moveMs = period * SWAP_MOVE_RATIO;
  const index = Math.min(Math.floor(elapsedMs / period), swapCount - 1);
  const local = elapsedMs - index * period;
  if (local < moveMs) {
    return {
      completed: index,
      active: { index, t: easeInOutCubic(local / moveMs) },
    };
  }
  return { completed: index + 1, active: null };
}

export type MotionBoardInput = {
  slots: BoardSlot[];
  letters: string[];
  swapCount: number;
  startedSwaps: readonly Swap[];
  correctTiles: readonly number[];
  now: number;
  motionStartedAt: number;
  solvedAt?: number | null;
  receivedAt?: ReadonlyMap<number, number>;
};

export function letterTilesFromMotion(input: MotionBoardInput): LetterTile[] {
  const {
    slots,
    letters,
    swapCount,
    startedSwaps,
    correctTiles,
    now,
    motionStartedAt,
    solvedAt = null,
    receivedAt,
  } = input;
  const grid = gridFromSlots(slots);
  const letterCells = grid.cells.filter((cell) => cell.type === "letter");
  const solved = solvedAt != null;
  const elapsed = solved
    ? MOTION_MS
    : now <= motionStartedAt
      ? 0
      : now - motionStartedAt >= MOTION_MS
        ? MOTION_MS
        : now - motionStartedAt;
  const clock = swapClock(elapsed, swapCount);
  const completedCount = Math.min(clock.completed, startedSwaps.length);
  const occupant = applySwaps(
    identityOccupant(letters.length),
    startedSwaps.slice(0, completedCount),
  );
  const activeIndex = clock.active?.index;
  const active =
    activeIndex !== undefined ? startedSwaps[activeIndex] : undefined;
  const t =
    activeIndex !== undefined && active
      ? swapProgressT(
          elapsed,
          swapCount,
          activeIndex,
          clock.active?.t ?? 0,
          receivedAt?.get(activeIndex),
          motionStartedAt,
        )
      : 0;
  const correctSet = new Set(correctTiles);
  const completedTiles = new Set<number>();
  for (const swap of startedSwaps.slice(0, completedCount)) {
    completedTiles.add(swap.a);
    completedTiles.add(swap.b);
  }

  return letters.map((char, tileId) => {
    const fromCellIndex = occupant.indexOf(tileId);
    const swapping =
      active != null && (fromCellIndex === active.a || fromCellIndex === active.b);
    const toCellIndex = swapping
      ? fromCellIndex === active.a
        ? active.b
        : active.a
      : fromCellIndex;
    const fromCell = letterCells[fromCellIndex];
    const toCell = letterCells[toCellIndex] ?? fromCell;
    const from = fromCell ? cellPosition(fromCell.row, fromCell.col) : { x: 0, y: 0 };
    const to = toCell ? cellPosition(toCell.row, toCell.col) : from;
    const correct =
      solved || (!swapping && (correctSet.has(tileId) || completedTiles.has(tileId)));
    return {
      id: tileId,
      char,
      x: from.x + (to.x - from.x) * t,
      y: from.y + (to.y - from.y) * t,
      moving: swapping && t > 0 && t < 1,
      correct,
    };
  });
}

function swapProgressT(
  elapsed: number,
  swapCount: number,
  index: number,
  scheduledT: number,
  receivedAt: number | undefined,
  motionStartedAt: number,
): number {
  const period = swapPeriodMs(swapCount);
  const moveMs = period * SWAP_MOVE_RATIO;
  const scheduledStart = index * period;
  const scheduledMoveEnd = scheduledStart + moveMs;
  if (receivedAt != null) {
    const receivedElapsed = receivedAt - motionStartedAt;
    if (receivedElapsed > scheduledStart && receivedElapsed < scheduledMoveEnd) {
      const duration = scheduledMoveEnd - receivedElapsed;
      return easeInOutCubic((elapsed - receivedElapsed) / duration);
    }
  }
  return scheduledT;
}

export function letterTiles(
  slots: BoardSlot[],
  letters: string[],
  homes: number[],
  now: number,
  motionStartedAt: number,
  solvedAt: number | null = null,
): LetterTile[] {
  const swaps = swapSequence(homes, boardSeed(letters, homes, motionStartedAt));
  const correctTiles = homes.flatMap((home, tileId) => (home === tileId ? [tileId] : []));
  return letterTilesFromMotion({
    slots,
    letters,
    swapCount: swaps.length,
    startedSwaps: swaps,
    correctTiles,
    now,
    motionStartedAt,
    solvedAt,
  });
}
