import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { BOARD_CELL_SIZE, MOTION_MS } from "../../shared/constants.js";
import {
  boardPixelSize,
  cellPosition,
  displayBoardText,
  gridFromSlots,
  type BoardSlot,
} from "../../shared/layout.js";
import {
  letterTiles,
  letterTilesFromMotion,
  type Swap,
} from "../../shared/swaps.js";

export function MotionBoard({
  letters,
  slots,
  homes,
  swapCount,
  startedSwaps,
  correctTiles,
  motionStartedAt,
  solvedAt,
  serverNow,
}: {
  letters: string[];
  slots: BoardSlot[];
  homes: number[];
  swapCount: number;
  startedSwaps: readonly { index: number; a: number; b: number }[];
  correctTiles: readonly number[];
  motionStartedAt: number;
  solvedAt: number | null;
  serverNow: number;
}) {
  const now = useMotionNow(motionStartedAt, serverNow, solvedAt);
  const receivedAt = useLiveSwapArrivals(startedSwaps, motionStartedAt, now);
  const grid = gridFromSlots(slots);
  const size = boardPixelSize(grid);
  const swaps: Swap[] = startedSwaps.map((swap) => ({ a: swap.a, b: swap.b }));
  const tiles =
    homes.length > 0
      ? letterTiles(slots, letters, homes, now, motionStartedAt, solvedAt)
      : letterTilesFromMotion({
          slots,
          letters,
          swapCount,
          startedSwaps: swaps,
          correctTiles,
          now,
          motionStartedAt,
          solvedAt,
          receivedAt,
        });
  const outerRef = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(1);

  useEffect(() => {
    const element = outerRef.current;
    if (!element) {
      return;
    }
    const fit = () => {
      const width = element.clientWidth;
      setScale(width > 0 ? Math.min(1, width / size.width) : 1);
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(element);
    return () => observer.disconnect();
  }, [size.width]);

  if (slots.length === 0) {
    return null;
  }

  return (
    <div ref={outerRef} className="w-full" style={{ height: size.height * scale }}>
      <div
        className="relative"
        style={{
          width: size.width,
          height: size.height,
          transform: `scale(${scale})`,
          transformOrigin: "top left",
        }}
      >
        {grid.cells.map((cell) => {
          const point = cellPosition(cell.row, cell.col);
          return (
            <div
              key={`cell-${cell.slotIndex}`}
              className={
                cell.type === "frozen" && cell.char === " "
                  ? "absolute"
                  : cell.type === "frozen"
                    ? "absolute flex items-center justify-center text-lg text-zinc-400"
                    : "absolute rounded border border-zinc-300 bg-white"
              }
              style={{
                left: point.x,
                top: point.y,
                width: BOARD_CELL_SIZE,
                height: BOARD_CELL_SIZE,
              }}
            >
              {cell.type === "frozen" && cell.char !== " "
                ? displayBoardText(cell.char)
                : null}
            </div>
          );
        })}
        {tiles.map((tile) => (
          <div
            key={`tile-${tile.id}`}
            className="absolute flex items-center justify-center rounded text-sm font-semibold"
            style={{
              left: tile.x,
              top: tile.y,
              width: BOARD_CELL_SIZE,
              height: BOARD_CELL_SIZE,
              zIndex: tile.moving ? 2 : 1,
              backgroundColor: tile.correct
                ? "var(--tile-correct-bg)"
                : "var(--tile-bg)",
              color: tile.correct ? "var(--tile-correct-fg)" : "var(--tile-fg)",
            }}
          >
            {displayBoardText(tile.char)}
          </div>
        ))}
      </div>
    </div>
  );
}

function useLiveSwapArrivals(
  startedSwaps: readonly { index: number }[],
  motionStartedAt: number,
  now: number,
): Map<number, number> {
  const roundRef = useRef(motionStartedAt);
  const knownRef = useRef(new Set<number>());
  const receivedRef = useRef(new Map<number, number>());
  const hydratedRef = useRef(false);
  const [, setTick] = useState(0);

  useLayoutEffect(() => {
    if (roundRef.current !== motionStartedAt) {
      roundRef.current = motionStartedAt;
      knownRef.current = new Set();
      receivedRef.current = new Map();
      hydratedRef.current = false;
    }
    if (!hydratedRef.current) {
      hydratedRef.current = true;
      knownRef.current = new Set(startedSwaps.map((swap) => swap.index));
      return;
    }
    let added = false;
    for (const swap of startedSwaps) {
      if (!knownRef.current.has(swap.index)) {
        knownRef.current.add(swap.index);
        receivedRef.current.set(swap.index, now);
        added = true;
      }
    }
    if (added) {
      setTick((tick) => tick + 1);
    }
  }, [startedSwaps, motionStartedAt, now]);

  return receivedRef.current;
}

function useMotionNow(
  motionStartedAt: number,
  serverNow: number,
  solvedAt: number | null,
): number {
  const offsetRef = useRef(Date.now() - serverNow);
  const [now, setNow] = useState(serverNow);

  useEffect(() => {
    offsetRef.current = Date.now() - serverNow;
    setNow(Date.now() - offsetRef.current);
  }, [motionStartedAt, serverNow, solvedAt]);

  useEffect(() => {
    if (solvedAt != null) {
      return;
    }
    let frame = 0;
    const tick = () => {
      const next = Date.now() - offsetRef.current;
      setNow(next);
      if (next < motionStartedAt + MOTION_MS) {
        frame = requestAnimationFrame(tick);
      }
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [motionStartedAt, serverNow, solvedAt]);

  return now;
}
