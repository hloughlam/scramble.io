import { useEffect, useRef, useState } from "react";
import { BOARD_CELL_SIZE } from "../../shared/constants.js";
import {
  boardPixelSize,
  cellPosition,
  gridFromSlots,
  letterTiles,
  type BoardSlot,
} from "../../shared/layout.js";
import { progress } from "../../shared/progress.js";

export function MotionBoard({
  letters,
  slots,
  homes,
  motionStartedAt,
  solvedAt,
  serverNow,
}: {
  letters: string[];
  slots: BoardSlot[];
  homes: number[];
  motionStartedAt: number;
  solvedAt: number | null;
  serverNow: number;
}) {
  const p = useMotionProgress(motionStartedAt, serverNow, solvedAt);
  const grid = gridFromSlots(slots);
  const size = boardPixelSize(grid);
  const tiles = letterTiles(slots, letters, homes, p);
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
                cell.type === "frozen"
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
              {cell.type === "frozen" && cell.char !== " " ? cell.char : null}
            </div>
          );
        })}
        {tiles.map((tile) => (
          <div
            key={`tile-${tile.id}`}
            className="absolute flex items-center justify-center rounded bg-zinc-900 text-sm font-semibold text-white"
            style={{
              left: tile.x,
              top: tile.y,
              width: BOARD_CELL_SIZE,
              height: BOARD_CELL_SIZE,
            }}
          >
            {tile.char}
          </div>
        ))}
      </div>
    </div>
  );
}

function useMotionProgress(
  motionStartedAt: number,
  serverNow: number,
  solvedAt: number | null,
): number {
  const offsetRef = useRef(Date.now() - serverNow);
  const [p, setP] = useState(() => progress(serverNow, motionStartedAt, solvedAt));

  useEffect(() => {
    offsetRef.current = Date.now() - serverNow;
    setP(progress(Date.now() - offsetRef.current, motionStartedAt, solvedAt));
  }, [motionStartedAt, serverNow, solvedAt]);

  useEffect(() => {
    let frame = 0;
    const tick = () => {
      const next = progress(Date.now() - offsetRef.current, motionStartedAt, solvedAt);
      setP(next);
      if (next < 1 && solvedAt == null) {
        frame = requestAnimationFrame(tick);
      }
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [motionStartedAt, serverNow, solvedAt]);

  return p;
}
