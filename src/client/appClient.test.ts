import assert from "node:assert/strict";
import { test } from "node:test";
import { parseServerMessage, type RoomSnapshot, type ServerMessage } from "../shared/protocol.js";
import {
  BACK_TO_HOME_LABEL,
  RESUME_FAILED_BODY,
  RESUME_FAILED_TITLE,
  createAppClient,
  type AppClient,
  type SocketStatus,
} from "./appClient.js";
import { CONNECT_TIMEOUT_MS } from "./reconnect.js";
import { startPingInterval } from "./ws.js";

class FakeSocket extends EventTarget {
  readyState: typeof WebSocket.CONNECTING | typeof WebSocket.OPEN | typeof WebSocket.CLOSED =
    WebSocket.CONNECTING;
  sent: string[] = [];
  closed = 0;

  send(data: string): void {
    this.sent.push(data);
  }

  open(): void {
    this.readyState = WebSocket.OPEN;
    this.dispatchEvent(new Event("open"));
  }

  close(): void {
    this.closed += 1;
    this.readyState = WebSocket.CLOSED;
    this.dispatchEvent(new Event("close"));
  }

  receive(message: ServerMessage): void {
    this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(message) }));
  }
}

type Session = { token: string; playerId: string; code: string };

function snapshot(code = "ABCD"): RoomSnapshot {
  return {
    type: "room_snapshot",
    serverNow: 1,
    you: { playerId: "p1", role: "competitor", canGuess: true },
    room: {
      code,
      phase: "lobby",
      hostPlayerId: "p1",
      roundCount: 5,
      roundIndex: 0,
      contentMode: "random",
      categoryId: null,
      categories: [],
      players: [
        {
          playerId: "p1",
          nickname: "Ada",
          role: "competitor",
          isHost: true,
          connected: true,
          score: 0,
          roundGuess: "unused",
        },
      ],
    },
  };
}

function sentTypes(socket: FakeSocket): string[] {
  return socket.sent.map((entry) => (JSON.parse(entry) as { type: string }).type);
}

function setupApp(reconnectDelayMs: (attempt: number) => number = () => 500) {
  const sockets: FakeSocket[] = [];
  const sessions = new Map<string, Session>();
  const codeRef = { current: "" };
  const snapshotRef = { current: null as RoomSnapshot | null };
  const settingsSeedRef = { current: null as string | null };
  const state = {
    status: "connecting" as SocketStatus,
    error: null as string | null,
    snapshot: null as RoomSnapshot | null,
    code: "",
    roundCount: 5,
    contentMode: "random" as const,
    categoryId: "",
  };
  const client: AppClient = createAppClient({
    connect: (onMessage) => {
      const socket = new FakeSocket();
      sockets.push(socket);
      socket.addEventListener("message", (event) => {
        const data = (event as MessageEvent).data;
        if (typeof data !== "string") {
          return;
        }
        const message = parseServerMessage(data);
        if (message) {
          onMessage(message);
        }
      });
      return socket;
    },
    startPingInterval,
    loadSession: (code) => sessions.get(code.toUpperCase()) ?? null,
    saveSession: (session) => {
      sessions.set(session.code.toUpperCase(), session);
    },
    clearSession: (code) => {
      sessions.delete(code.toUpperCase());
    },
    reconnectDelayMs,
    handlers: {
      setError: (value) => {
        state.error = value;
      },
      setSnapshot: (value) => {
        snapshotRef.current = value;
        state.snapshot = value;
      },
      setRoundCount: (value) => {
        state.roundCount = value;
      },
      setContentMode: (value) => {
        state.contentMode = value as typeof state.contentMode;
      },
      setCategoryId: (value) => {
        state.categoryId = value;
      },
      setStatus: (value) => {
        state.status = value;
      },
      setCode: (value) => {
        state.code = value;
        codeRef.current = value;
      },
      codeRef,
      snapshotRef,
      settingsSeedRef,
    },
  });
  return { client, sockets, sessions, codeRef, state };
}

function enterRoom(client: AppClient, sockets: FakeSocket[], code = "ABCD"): void {
  client.start();
  sockets[0]!.open();
  client.createRoom("Ada");
  sockets[0]!.receive({
    type: "session_granted",
    playerId: "p1",
    token: "tok",
    code,
  });
  sockets[0]!.receive(snapshot(code));
}

test("failed auto-resume shows an expired-spot screen and Back to home restores Create and Join", (t) => {
  t.mock.timers.enable({ apis: ["setInterval", "setTimeout"] });
  const { client, sockets, codeRef, state } = setupApp();
  enterRoom(client, sockets);
  assert.equal(state.status, "open");
  assert.equal(state.snapshot?.room.code, "ABCD");

  sockets[0]!.close();
  t.mock.timers.tick(500);
  assert.equal(sockets.length, 2);
  sockets[1]!.open();
  assert.deepEqual(sentTypes(sockets[1]!).filter((type) => type === "resume"), ["resume"]);

  sockets[1]!.receive({
    type: "error",
    code: "resume_failed",
    message: "Session expired",
  });

  assert.notEqual(state.status, "closed");
  assert.equal(state.status, "resume_failed");
  assert.match(RESUME_FAILED_TITLE, /couldn.?t rejoin/i);
  assert.match(RESUME_FAILED_BODY, /game ended|spot expired/i);
  assert.equal(BACK_TO_HOME_LABEL, "Back to home");

  client.goHome();
  assert.equal(state.snapshot, null);
  assert.equal(state.error, null);
  assert.equal(codeRef.current, "");
  assert.equal(sockets.length, 3);
  sockets[2]!.open();
  assert.equal(state.status, "open");
  assert.equal(client.getSocket(), sockets[2]);

  client.createRoom("Ada");
  assert.ok(sentTypes(sockets[2]!).includes("create_room"));
  codeRef.current = "WXYZ";
  client.joinRoom("WXYZ", "Ada");
  assert.ok(sentTypes(sockets[2]!).includes("join_room"));
  client.stop();
});

test("auto-resume only happens when this tab was already in a room", (t) => {
  t.mock.timers.enable({ apis: ["setInterval", "setTimeout"] });
  const { client, sockets, sessions, codeRef, state } = setupApp();
  sessions.set("ABCD", { token: "saved", playerId: "p1", code: "ABCD" });
  codeRef.current = "ABCD";
  state.code = "ABCD";

  client.start();
  sockets[0]!.open();
  assert.deepEqual(
    sentTypes(sockets[0]!).filter((type) => type === "resume"),
    [],
    "typing a saved code must not resume until Join",
  );

  sockets[0]!.close();
  t.mock.timers.tick(500);
  sockets[1]!.open();
  assert.deepEqual(
    sentTypes(sockets[1]!).filter((type) => type === "resume"),
    [],
    "a drop on the home screen must not resume the typed code",
  );

  client.joinRoom("ABCD", "Ada");
  assert.deepEqual(sentTypes(sockets[1]!).filter((type) => type === "resume"), ["resume"]);
  sockets[1]!.receive({
    type: "session_granted",
    playerId: "p1",
    token: "saved",
    code: "ABCD",
  });
  sockets[1]!.receive(snapshot());

  sessions.set("WXYZ", { token: "other", playerId: "p2", code: "WXYZ" });
  codeRef.current = "WXYZ";
  sockets[1]!.close();
  t.mock.timers.tick(500);
  sockets[2]!.open();
  const resumes = sockets[2]!.sent
    .map((entry) => JSON.parse(entry) as { type: string; token?: string })
    .filter((entry) => entry.type === "resume");
  assert.deepEqual(resumes, [{ type: "resume", token: "saved" }]);
  client.stop();
});

test("a missing pong within 10s reconnects immediately and ignores the old socket", (t) => {
  t.mock.timers.enable({ apis: ["setInterval", "setTimeout"] });
  const { client, sockets, state } = setupApp();
  enterRoom(client, sockets);
  assert.equal(sentTypes(sockets[0]!).includes("ping"), true);

  t.mock.timers.tick(9_999);
  assert.equal(sockets.length, 1);
  assert.equal(state.status, "open");

  t.mock.timers.tick(1);
  assert.equal(state.status, "connecting");
  assert.equal(sockets.length, 2);
  assert.ok(sockets[0]!.closed >= 1);
  const pingAfterTimeout = sentTypes(sockets[0]!).filter((type) => type === "ping").length;

  sockets[0]!.receive({ type: "pong", serverNow: 2 });
  sockets[0]!.receive(snapshot("LATE"));
  sockets[0]!.close();
  t.mock.timers.tick(5_000);
  assert.equal(state.snapshot?.room.code, "ABCD");
  assert.equal(sockets.length, 2);
  assert.equal(
    sentTypes(sockets[0]!).filter((type) => type === "ping").length,
    pingAfterTimeout,
  );

  sockets[1]!.open();
  assert.equal(state.status, "open");
  sockets[1]!.receive({ type: "pong", serverNow: 3 });
  t.mock.timers.tick(30_000);
  sockets[1]!.receive({ type: "pong", serverNow: 4 });
  t.mock.timers.tick(10_000);
  assert.equal(sockets.length, 2);
  client.stop();
});

test("a replacement socket that never opens is abandoned after 10s and retried with backoff", (t) => {
  t.mock.timers.enable({ apis: ["setInterval", "setTimeout"] });
  const { client, sockets, state } = setupApp();
  enterRoom(client, sockets);
  sockets[0]!.close();
  t.mock.timers.tick(500);
  assert.equal(sockets.length, 2);
  assert.equal(state.status, "connecting");
  assert.equal(sockets[1]!.readyState, WebSocket.CONNECTING);

  t.mock.timers.tick(CONNECT_TIMEOUT_MS - 1);
  assert.equal(sockets.length, 2, "must not abandon before 10s");
  t.mock.timers.tick(1);
  assert.ok(sockets[1]!.closed >= 1);
  assert.equal(sockets.length, 2, "retry waits for backoff after a hung CONNECTING socket");
  t.mock.timers.tick(499);
  assert.equal(sockets.length, 2);
  t.mock.timers.tick(1);
  assert.equal(sockets.length, 3);
  assert.equal(state.status, "connecting");
  assert.equal(sockets[2]!.readyState, WebSocket.CONNECTING);

  sockets[1]!.open();
  sockets[1]!.receive(snapshot("LATE"));
  sockets[1]!.close();
  t.mock.timers.tick(5_000);
  assert.equal(state.snapshot?.room.code, "ABCD");
  assert.equal(state.status, "connecting");
  assert.equal(sockets.length, 3);
  client.stop();
});

test("repeated hung connections keep retrying with increasing backoff", (t) => {
  t.mock.timers.enable({ apis: ["setInterval", "setTimeout"] });
  const delays: number[] = [];
  const { client, sockets, state } = setupApp((attempt) => {
    delays.push(attempt);
    return 100 * (attempt + 1);
  });
  client.start();
  assert.equal(sockets.length, 1);
  assert.equal(state.status, "connecting");

  t.mock.timers.tick(CONNECT_TIMEOUT_MS);
  assert.equal(sockets.length, 1);
  t.mock.timers.tick(99);
  assert.equal(sockets.length, 1);
  t.mock.timers.tick(1);
  assert.equal(sockets.length, 2);

  t.mock.timers.tick(CONNECT_TIMEOUT_MS);
  assert.equal(sockets.length, 2);
  t.mock.timers.tick(199);
  assert.equal(sockets.length, 2);
  t.mock.timers.tick(1);
  assert.equal(sockets.length, 3);
  assert.deepEqual(delays, [0, 1]);
  client.stop();
});

test("swap_started appends a swap and does not clear a client error", (t) => {
  t.mock.timers.enable({ apis: ["setInterval", "setTimeout"] });
  const { client, sockets, state } = setupApp();
  enterRoom(client, sockets);
  sockets[0]!.receive({
    type: "error",
    code: "invalid_guess",
    message: "Enter a guess.",
  });
  assert.equal(state.error, "Enter a guess.");
  sockets[0]!.receive({
    type: "swap_started",
    index: 0,
    a: 0,
    b: 1,
    serverNow: 4,
  });
  assert.equal(state.error, "Enter a guess.");
  assert.deepEqual(state.snapshot?.room.startedSwaps, [{ index: 0, a: 0, b: 1 }]);
  assert.equal(state.snapshot?.serverNow, 4);
  client.stop();
});

test("stop() cancels a hung CONNECTING watchdog so no later retry runs", (t) => {
  t.mock.timers.enable({ apis: ["setInterval", "setTimeout"] });
  const { client, sockets } = setupApp();
  client.start();
  assert.equal(sockets.length, 1);
  client.stop();
  t.mock.timers.tick(60_000);
  assert.equal(sockets.length, 1);
});
