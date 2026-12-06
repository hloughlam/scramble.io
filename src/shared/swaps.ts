import { MOTION_MS, SWAP_MOVE_RATIO } from "./constants.js";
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

export function swapSequence(homes: number[]): Swap[] {
  const n = homes.length;
  const occupant = homes.map((_, index) => index);
  const location = homes.map((_, index) => index);
  const whoBelongs = new Array<number>(n);
  for (let tile = 0; tile < n; tile += 1) {
    whoBelongs[homes[tile] ?? tile] = tile;
  }
  const swaps: Swap[] = [];
  for (let cell = 0; cell < n; cell += 1) {
    const desired = whoBelongs[cell] ?? cell;
    const current = occupant[cell] ?? cell;
    if (current === desired) {
      continue;
    }
    const other = location[desired] ?? cell;
    swaps.push({ a: cell, b: other });
    occupant[other] = current;
    location[current] = other;
    occupant[cell] = desired;
    location[desired] = cell;
  }
  return swaps;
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
  return swapCount > 0 ? MOTION_MS / swapCount : MOTION_MS;
}

export function swapMoveMs(swapCount: number): number {
  return swapPeriodMs(swapCount) * SWAP_MOVE_RATIO;
}

export function swapClock(elapsedMs: number, swapCount: number): SwapClock {
  if (swapCount <= 0 || elapsedMs <= 0) {
    return { completed: 0, active: null };
  }
  if (elapsedMs >= MOTION_MS) {
    return { completed: swapCount, active: null };
  }
  const period = swapPeriodMs(swapCount);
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

export function letterTiles(
  slots: BoardSlot[],
  letters: string[],
  homes: number[],
  now: number,
  motionStartedAt: number,
  solvedAt: number | null = null,
): LetterTile[] {
  const grid = gridFromSlots(slots);
  const letterCells = grid.cells.filter((cell) => cell.type === "letter");
  const swaps = swapSequence(homes);
  const solved = solvedAt != null;
  const elapsed = solved
    ? MOTION_MS
    : now <= motionStartedAt
      ? 0
      : now - motionStartedAt >= MOTION_MS
        ? MOTION_MS
        : now - motionStartedAt;
  const clock = swapClock(elapsed, swaps.length);
  const occupant = applySwaps(
    identityOccupant(letters.length),
    swaps.slice(0, clock.completed),
  );
  const active = clock.active ? swaps[clock.active.index] : undefined;
  const t = clock.active?.t ?? 0;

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
    return {
      id: tileId,
      char,
      x: from.x + (to.x - from.x) * t,
      y: from.y + (to.y - from.y) * t,
      moving: swapping && t > 0 && t < 1,
    };
  });
}
