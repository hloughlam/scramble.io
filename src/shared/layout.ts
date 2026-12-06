import {
  BOARD_CELL_GAP,
  BOARD_CELL_SIZE,
  BOARD_COLUMNS,
} from "./constants.js";

export type BoardSlot =
  | { type: "letter" }
  | { type: "frozen"; char: string };

export type BoardLayout = {
  letters: string[];
  slots: BoardSlot[];
};

export type GridCell = BoardSlot & {
  row: number;
  col: number;
  slotIndex: number;
};

export type BoardGrid = {
  cells: GridCell[];
  rows: number;
  cols: number;
};

export type Point = {
  x: number;
  y: number;
};

export type LetterTile = {
  id: number;
  char: string;
  x: number;
  y: number;
};

export function layoutAnswer(answerDisplay: string): BoardLayout {
  const letters: string[] = [];
  const slots: BoardSlot[] = [];
  for (const char of [...answerDisplay]) {
    if (/\p{L}/u.test(char)) {
      letters.push(char);
      slots.push({ type: "letter" });
    } else {
      slots.push({ type: "frozen", char });
    }
  }
  return { letters, slots };
}

export function scrambleLetters(
  letters: string[],
  random: () => number = Math.random,
): string[] {
  const copy = [...letters];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    const current = copy[i]!;
    copy[i] = copy[j]!;
    copy[j] = current;
  }
  return copy;
}

export function assignHomes(original: string[], scrambled: string[]): number[] {
  const taken = original.map(() => false);
  return scrambled.map((char) => {
    const home = original.findIndex((candidate, index) => candidate === char && !taken[index]);
    if (home < 0) {
      return 0;
    }
    taken[home] = true;
    return home;
  });
}

export function gridFromSlots(
  slots: BoardSlot[],
  maxCols = BOARD_COLUMNS,
): BoardGrid {
  const cells: GridCell[] = [];
  let row = 0;
  let col = 0;
  let i = 0;
  while (i < slots.length) {
    const slot = slots[i]!;
    if (slot.type === "frozen" && slot.char === " ") {
      if (col > 0 && col < maxCols) {
        cells.push({ ...slot, row, col, slotIndex: i });
        col += 1;
      } else if (col >= maxCols) {
        row += 1;
        col = 0;
      }
      i += 1;
      continue;
    }
    let end = i;
    while (end < slots.length) {
      const next = slots[end]!;
      if (next.type === "frozen" && next.char === " ") {
        break;
      }
      end += 1;
    }
    const wordLen = end - i;
    if (col > 0 && col + wordLen > maxCols) {
      row += 1;
      col = 0;
    }
    while (i < end) {
      if (col >= maxCols) {
        row += 1;
        col = 0;
      }
      cells.push({ ...slots[i]!, row, col, slotIndex: i });
      col += 1;
      i += 1;
    }
  }
  const cols = cells.reduce((max, cell) => Math.max(max, cell.col + 1), 0);
  const rows = cells.reduce((max, cell) => Math.max(max, cell.row + 1), 0);
  return { cells, rows, cols };
}

export function cellPosition(row: number, col: number): Point {
  return {
    x: col * (BOARD_CELL_SIZE + BOARD_CELL_GAP),
    y: row * (BOARD_CELL_SIZE + BOARD_CELL_GAP),
  };
}

export function boardPixelSize(grid: BoardGrid): { width: number; height: number } {
  return {
    width: Math.max(grid.cols, 1) * BOARD_CELL_SIZE + Math.max(grid.cols - 1, 0) * BOARD_CELL_GAP,
    height: Math.max(grid.rows, 1) * BOARD_CELL_SIZE + Math.max(grid.rows - 1, 0) * BOARD_CELL_GAP,
  };
}

export function letterTiles(
  slots: BoardSlot[],
  letters: string[],
  homes: number[],
  p: number,
): LetterTile[] {
  const grid = gridFromSlots(slots);
  const letterCells = grid.cells.filter((cell) => cell.type === "letter");
  const t = p < 0 ? 0 : p > 1 ? 1 : p;
  return letters.map((char, id) => {
    const fromCell = letterCells[id];
    const homeIndex = homes[id] ?? id;
    const toCell = letterCells[homeIndex] ?? fromCell;
    const from = fromCell ? cellPosition(fromCell.row, fromCell.col) : { x: 0, y: 0 };
    const to = toCell ? cellPosition(toCell.row, toCell.col) : from;
    return {
      id,
      char,
      x: from.x + (to.x - from.x) * t,
      y: from.y + (to.y - from.y) * t,
    };
  });
}
