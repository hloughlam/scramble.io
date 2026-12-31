import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  MAX_ROUNDS,
  MIN_COMPETITORS,
  MIN_ROUNDS,
} from "../shared/constants.js";
import type {
  ContentMode,
  RoomSnapshot,
  ServerMessage,
} from "../shared/protocol.js";
import { displayBoardText } from "../shared/layout.js";
import { MotionBoard } from "./board/Board.js";
import {
  createSocketController,
  shouldReconnect,
  storedResumeToken,
  terminalStopReason,
} from "./reconnect.js";
import { clearSession, loadSession, saveSession } from "./session.js";
import { connect, send, startPingInterval } from "./ws.js";

type SocketStatus = "connecting" | "open" | "replaced" | "ended" | "closed";

export function App() {
  const socketRef = useRef<WebSocket | null>(null);
  const codeRef = useRef("");
  const [status, setStatus] = useState<SocketStatus>("connecting");
  const [error, setError] = useState<string | null>(null);
  const [snapshot, setSnapshot] = useState<RoomSnapshot | null>(null);
  const [nickname, setNickname] = useState("");
  const [code, setCode] = useState("");
  const [roundCount, setRoundCount] = useState(5);
  const [contentMode, setContentMode] = useState<ContentMode>("random");
  const [categoryId, setCategoryId] = useState("");
  const settingsSeedRef = useRef<string | null>(null);
  const haltRef = useRef<string | null>(null);
  const autoResumeRef = useRef(false);
  const stopControllerRef = useRef(() => {});
  codeRef.current = code;

  useEffect(() => {
    const controller = createSocketController({
      connect: () =>
        connect((message) => {
          applyMessage(message, {
            setError,
            setSnapshot,
            setRoundCount,
            setContentMode,
            setCategoryId,
            setStatus,
            setCode,
            codeRef,
            settingsSeedRef,
            haltRef,
            autoResumeRef,
            stopController: () => stopControllerRef.current(),
          });
        }),
      startPingInterval,
      shouldReconnect: () => shouldReconnect(haltRef.current),
      onConnecting: () => {
        setStatus((current) =>
          current === "replaced" || current === "ended" || current === "closed"
            ? current
            : "connecting",
        );
      },
      onOpen: (socket) => {
        socketRef.current = socket as WebSocket;
        setStatus("open");
        const token = storedResumeToken(codeRef.current, loadSession);
        if (token) {
          autoResumeRef.current = true;
          send(socket, { type: "resume", token });
        }
      },
    });
    stopControllerRef.current = () => controller.stop();
    controller.start();
    return () => {
      controller.stop();
      socketRef.current = null;
    };
  }, []);

  function onCreate(): void {
    const current = socketRef.current;
    if (!current) {
      return;
    }
    setError(null);
    send(current, { type: "create_room", nickname });
  }

  function onJoin(): void {
    const current = socketRef.current;
    if (!current) {
      return;
    }
    setError(null);
    const stored = loadSession(code);
    if (stored) {
      autoResumeRef.current = false;
      send(current, { type: "resume", token: stored.token });
      return;
    }
    send(current, { type: "join_room", code, nickname });
  }

  function onStart(): void {
    const current = socketRef.current;
    if (current) {
      send(current, {
        type: "start_game",
        roundCount,
        contentMode,
        categoryId: contentMode === "category" ? categoryId || null : null,
      });
    }
  }

  function onSaveSettings(): void {
    const current = socketRef.current;
    if (current) {
      send(current, {
        type: "update_settings",
        roundCount,
        contentMode,
        categoryId: contentMode === "category" ? categoryId || null : null,
      });
    }
  }

  function onGuess(text: string): void {
    const current = socketRef.current;
    if (current) {
      send(current, { type: "submit_guess", text });
    }
  }

  function onSkip(): void {
    const current = socketRef.current;
    if (current) {
      send(current, { type: "skip_round" });
    }
  }

  if (status === "replaced") {
    return (
      <Shell title="Playing in another tab">
        <p className="text-sm text-zinc-600">
          This room is open in another browser tab. Close this tab or refresh
          to take over again.
        </p>
      </Shell>
    );
  }

  if (status === "ended") {
    return (
      <Shell title="Room ended">
        <p className="text-sm text-zinc-600">
          This room is no longer available. Refresh to create or join another.
        </p>
      </Shell>
    );
  }

  if (status === "closed") {
    return (
      <Shell title="Disconnected">
        <p className="text-sm text-zinc-600">Refresh the page to reconnect.</p>
      </Shell>
    );
  }

  if (snapshot && snapshot.room.phase === "lobby") {
    return (
      <Lobby
        snapshot={snapshot}
        error={error}
        reconnecting={status === "connecting"}
        roundCount={roundCount}
        contentMode={contentMode}
        categoryId={categoryId}
        onRoundCount={setRoundCount}
        onContentMode={setContentMode}
        onCategoryId={setCategoryId}
        onSaveSettings={onSaveSettings}
        onStart={onStart}
      />
    );
  }

  if (snapshot) {
    return (
      <Game
        snapshot={snapshot}
        error={error}
        reconnecting={status === "connecting"}
        onGuess={onGuess}
        onSkip={onSkip}
      />
    );
  }

  return (
    <Shell title="scramble.io">
      <p className="text-sm text-zinc-500">Create a room or join with a code.</p>
      {status === "connecting" ? (
        <p className="text-sm text-zinc-500">Connecting…</p>
      ) : null}
      {error ? <p className="text-sm text-red-600">{error}</p> : null}
      <label className="grid gap-1 text-sm">
        <span className="text-zinc-500">Nickname</span>
        <input
          className="rounded-md border border-zinc-300 px-3 py-2"
          value={nickname}
          onChange={(event) => setNickname(event.target.value)}
          maxLength={32}
        />
      </label>
      <button
        className="rounded-md bg-zinc-900 px-3 py-2 text-sm font-medium text-white"
        type="button"
        onClick={onCreate}
        disabled={status !== "open"}
      >
        Create room
      </button>
      <div className="flex gap-2">
        <input
          className="min-w-0 flex-1 rounded-md border border-zinc-300 px-3 py-2 uppercase"
          placeholder="Room code"
          value={code}
          onChange={(event) => setCode(event.target.value)}
        />
        <button
          className="rounded-md border border-zinc-300 px-3 py-2 text-sm font-medium"
          type="button"
          onClick={onJoin}
          disabled={status !== "open"}
        >
          Join
        </button>
      </div>
    </Shell>
  );
}

function applyMessage(
  message: ServerMessage,
  handlers: {
    setError: (value: string | null) => void;
    setSnapshot: (value: RoomSnapshot) => void;
    setRoundCount: (value: number) => void;
    setContentMode: (value: ContentMode) => void;
    setCategoryId: (value: string) => void;
    setStatus: (value: SocketStatus) => void;
    setCode: (value: string) => void;
    codeRef: { current: string };
    settingsSeedRef: { current: string | null };
    haltRef: { current: string | null };
    autoResumeRef: { current: boolean };
    stopController: () => void;
  },
): void {
  const stopReason = terminalStopReason(message, handlers.autoResumeRef.current);
  switch (message.type) {
    case "error":
      handlers.setError(message.message);
      if (message.code === "resume_failed" && handlers.codeRef.current.trim()) {
        clearSession(handlers.codeRef.current);
        if (stopReason === "resume_failed") {
          handlers.haltRef.current = "resume_failed";
          handlers.setStatus("closed");
          handlers.stopController();
        }
      }
      handlers.autoResumeRef.current = false;
      break;
    case "session_granted":
      saveSession({
        token: message.token,
        playerId: message.playerId,
        code: message.code,
      });
      handlers.setCode(message.code);
      handlers.setError(null);
      handlers.autoResumeRef.current = false;
      break;
    case "room_snapshot": {
      handlers.setSnapshot(message);
      const youAreHost = message.room.players.some(
        (player) => player.playerId === message.you.playerId && player.isHost,
      );
      const seedKey = `${message.room.code}:${message.you.playerId}`;
      const keepLocalLobbyForm =
        message.room.phase === "lobby" &&
        youAreHost &&
        handlers.settingsSeedRef.current === seedKey;
      if (!keepLocalLobbyForm) {
        handlers.setRoundCount(message.room.roundCount);
        handlers.setContentMode(message.room.contentMode);
        handlers.setCategoryId(message.room.categoryId ?? "");
        if (message.room.phase === "lobby" && youAreHost) {
          handlers.settingsSeedRef.current = seedKey;
        }
      }
      handlers.setError(null);
      handlers.autoResumeRef.current = false;
      break;
    }
    case "session_replaced":
      handlers.haltRef.current = "replaced";
      handlers.setStatus("replaced");
      handlers.stopController();
      break;
    case "server_restarting":
      break;
    case "room_ended":
      if (handlers.codeRef.current.trim()) {
        clearSession(handlers.codeRef.current);
      }
      handlers.haltRef.current = "ended";
      handlers.setStatus("ended");
      handlers.stopController();
      break;
    default:
      break;
  }
}

function Shell({ title, children }: { title: string; children: ReactNode }) {
  return (
    <main className="mx-auto flex min-h-screen max-w-lg flex-col justify-center gap-6 px-6 py-10">
      <h1 className="text-2xl font-semibold tracking-tight text-zinc-900">{title}</h1>
      {children}
    </main>
  );
}

function contentLabel(snapshot: RoomSnapshot): string {
  if (snapshot.room.contentMode === "random") {
    return "Random prompts";
  }
  const selected = snapshot.room.categories.find(
    (category) => category.id === snapshot.room.categoryId,
  );
  return selected ? selected.name : "Category";
}

function Lobby({
  snapshot,
  error,
  reconnecting,
  roundCount,
  contentMode,
  categoryId,
  onRoundCount,
  onContentMode,
  onCategoryId,
  onSaveSettings,
  onStart,
}: {
  snapshot: RoomSnapshot;
  error: string | null;
  reconnecting: boolean;
  roundCount: number;
  contentMode: ContentMode;
  categoryId: string;
  onRoundCount: (value: number) => void;
  onContentMode: (value: ContentMode) => void;
  onCategoryId: (value: string) => void;
  onSaveSettings: () => void;
  onStart: () => void;
}) {
  const you = snapshot.room.players.find(
    (player) => player.playerId === snapshot.you.playerId,
  );
  const connectedCompetitors = snapshot.room.players.filter(
    (player) => player.role === "competitor" && player.connected,
  ).length;
  const canStart =
    Boolean(you?.isHost) &&
    snapshot.room.phase === "lobby" &&
    connectedCompetitors >= MIN_COMPETITORS;

  return (
    <Shell title={`Room ${snapshot.room.code}`}>
      <p className="text-sm text-zinc-500">Waiting in the lobby.</p>
      {reconnecting ? <p className="text-sm text-zinc-500">Reconnecting…</p> : null}
      {error ? <p className="text-sm text-red-600">{error}</p> : null}
      <PlayerList snapshot={snapshot} />
      {you?.isHost && snapshot.room.phase === "lobby" ? (
        <div className="grid gap-3">
          <div className="flex items-end gap-2">
            <label className="grid flex-1 gap-1 text-sm">
              <span className="text-zinc-500">Rounds</span>
              <input
                className="rounded-md border border-zinc-300 px-3 py-2"
                type="number"
                min={MIN_ROUNDS}
                max={MAX_ROUNDS}
                value={roundCount}
                onChange={(event) => onRoundCount(Number(event.target.value))}
              />
            </label>
            <button
              className="rounded-md border border-zinc-300 px-3 py-2 text-sm"
              type="button"
              onClick={onSaveSettings}
            >
              Save
            </button>
          </div>
          <fieldset className="grid gap-2 text-sm">
            <legend className="text-zinc-500">Prompts</legend>
            <label className="flex items-center gap-2">
              <input
                type="radio"
                name="contentMode"
                checked={contentMode === "random"}
                onChange={() => onContentMode("random")}
              />
              Random
            </label>
            <label className="flex items-center gap-2">
              <input
                type="radio"
                name="contentMode"
                checked={contentMode === "category"}
                onChange={() => onContentMode("category")}
              />
              Category
            </label>
            {contentMode === "category" ? (
              <label className="grid gap-1">
                <span className="text-zinc-500">Category</span>
                <select
                  className="rounded-md border border-zinc-300 px-3 py-2"
                  value={categoryId}
                  onChange={(event) => onCategoryId(event.target.value)}
                >
                  <option value="">Select a category</option>
                  {snapshot.room.categories.map((category) => (
                    <option key={category.id} value={category.id}>
                      {category.name}
                    </option>
                  ))}
                </select>
              </label>
            ) : null}
          </fieldset>
        </div>
      ) : (
        <p className="text-sm text-zinc-500">
          {snapshot.room.roundCount} rounds · {contentLabel(snapshot)}
        </p>
      )}
      {you?.isHost && snapshot.room.phase === "lobby" ? (
        <button
          className="rounded-md bg-zinc-900 px-3 py-2 text-sm font-medium text-white disabled:bg-zinc-400"
          type="button"
          onClick={onStart}
          disabled={!canStart}
        >
          Start game
        </button>
      ) : null}
    </Shell>
  );
}

function Game({
  snapshot,
  error,
  reconnecting,
  onGuess,
  onSkip,
}: {
  snapshot: RoomSnapshot;
  error: string | null;
  reconnecting: boolean;
  onGuess: (text: string) => void;
  onSkip: () => void;
}) {
  const [guess, setGuess] = useState("");
  const remainingMs =
    snapshot.room.phase === "playing" && snapshot.room.skipUnlockedAt != null
      ? snapshot.room.skipUnlockedAt - snapshot.serverNow
      : null;
  const skipUnlocked = useUnlocked(remainingMs);
  const you = snapshot.room.players.find(
    (player) => player.playerId === snapshot.you.playerId,
  );

  useEffect(() => {
    setGuess("");
  }, [snapshot.room.roundIndex, snapshot.room.phase]);

  const title =
    snapshot.room.phase === "results"
      ? "Game over"
      : snapshot.room.phase === "revealing"
        ? "Answer"
        : `Round ${snapshot.room.roundIndex} of ${snapshot.room.roundCount}`;

  return (
    <Shell title={title}>
      <p className="text-sm text-zinc-500">Room {snapshot.room.code}</p>
      {reconnecting ? <p className="text-sm text-zinc-500">Reconnecting…</p> : null}
      {error ? <p className="text-sm text-red-600">{error}</p> : null}
      {snapshot.room.phase !== "results" ? (
        <MotionBoard
          letters={snapshot.room.letters ?? []}
          slots={snapshot.room.slots ?? []}
          homes={snapshot.room.homes ?? []}
          motionStartedAt={snapshot.room.motionStartedAt ?? snapshot.serverNow}
          solvedAt={snapshot.room.solvedAt ?? null}
          serverNow={snapshot.serverNow}
        />
      ) : null}
      {snapshot.room.phase === "revealing" || snapshot.room.phase === "results" ? (
        <RevealBanner snapshot={snapshot} />
      ) : null}
      {snapshot.you.canGuess ? (
        <form
          className="flex gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            onGuess(guess);
          }}
        >
          <input
            className="min-w-0 flex-1 rounded-md border border-zinc-300 px-3 py-2"
            value={guess}
            onChange={(event) => setGuess(event.target.value)}
            maxLength={80}
            placeholder="Your guess"
            autoComplete="off"
          />
          <button
            className="rounded-md bg-zinc-900 px-3 py-2 text-sm font-medium text-white"
            type="submit"
          >
            Guess
          </button>
        </form>
      ) : null}
      {you?.role === "competitor" &&
      snapshot.room.phase === "playing" &&
      !snapshot.you.canGuess ? (
        <p className="text-sm text-zinc-500">You are out this round.</p>
      ) : null}
      {you?.role === "spectator" ? (
        <p className="text-sm text-zinc-500">You are spectating. No guessing.</p>
      ) : null}
      {you?.isHost && snapshot.room.phase === "playing" ? (
        <button
          className="rounded-md border border-zinc-300 px-3 py-2 text-sm font-medium disabled:text-zinc-400"
          type="button"
          onClick={onSkip}
          disabled={!skipUnlocked}
        >
          {skipUnlocked ? "Skip round" : "Skip after letters finish moving"}
        </button>
      ) : null}
      <PlayerList snapshot={snapshot} />
    </Shell>
  );
}

function RevealBanner({ snapshot }: { snapshot: RoomSnapshot }) {
  const winner = snapshot.room.players.find(
    (player) => player.playerId === snapshot.room.winnerPlayerId,
  );
  const reason =
    snapshot.room.revealReason === "solved" && winner
      ? `${winner.nickname} scored +1`
      : snapshot.room.revealReason === "skipped"
        ? "Host skipped. No points this round."
        : "No one got it. No points this round.";
  return (
    <div className="rounded-lg border border-zinc-200 bg-zinc-50 px-3 py-3">
      {snapshot.room.answerDisplay ? (
        <p className="text-lg font-semibold text-zinc-900">
          {displayBoardText(snapshot.room.answerDisplay)}
        </p>
      ) : null}
      <p className="text-sm text-zinc-600">{reason}</p>
    </div>
  );
}

function PlayerList({ snapshot }: { snapshot: RoomSnapshot }) {
  return (
    <ul className="divide-y divide-zinc-200 rounded-lg border border-zinc-200">
      {snapshot.room.players.map((player) => (
        <li
          key={player.playerId}
          className="flex items-center justify-between gap-3 px-3 py-2 text-sm"
        >
          <span className={player.connected ? "text-zinc-900" : "text-zinc-400"}>
            {player.nickname}
            {player.playerId === snapshot.you.playerId ? " (you)" : ""}
          </span>
          <span className="text-zinc-500">
            {player.score}
            {player.isHost ? " · host" : ""}
            {player.role === "spectator" ? " · spectator" : ""}
            {player.roundGuess === "wrong" || player.roundGuess === "forfeited"
              ? " · out"
              : ""}
            {player.roundGuess === "correct" ? " · solved" : ""}
            {player.connected ? "" : " · away"}
          </span>
        </li>
      ))}
    </ul>
  );
}

function useUnlocked(remainingMs: number | null): boolean {
  const [unlocked, setUnlocked] = useState(remainingMs !== null && remainingMs <= 0);
  useEffect(() => {
    if (remainingMs === null) {
      setUnlocked(false);
      return;
    }
    if (remainingMs <= 0) {
      setUnlocked(true);
      return;
    }
    setUnlocked(false);
    const timer = window.setTimeout(() => setUnlocked(true), remainingMs);
    return () => window.clearTimeout(timer);
  }, [remainingMs]);
  return unlocked;
}
