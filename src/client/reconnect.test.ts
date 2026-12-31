import assert from "node:assert/strict";
import { test } from "node:test";
import type { ServerMessage } from "../shared/protocol.js";
import {
  RECONNECT_BASE_MS,
  RECONNECT_MAX_MS,
  autoResumeToken,
  createSocketController,
  reconnectDelayMs,
  shouldReconnect,
  storedResumeToken,
  terminalStopReason,
} from "./reconnect.js";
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
}

test("reconnect delay grows with attempt and caps", () => {
  const full = () => 0.999;
  assert.ok(reconnectDelayMs(0, full) < RECONNECT_BASE_MS);
  assert.ok(reconnectDelayMs(1, full) < RECONNECT_BASE_MS * 2);
  assert.ok(reconnectDelayMs(2, full) < RECONNECT_BASE_MS * 4);
  assert.equal(reconnectDelayMs(20, () => 1), RECONNECT_MAX_MS);
  assert.equal(reconnectDelayMs(0, () => 0), 0);
});

test("shouldReconnect is false after replaced, ended, or resume_failed", () => {
  assert.equal(shouldReconnect(null), true);
  assert.equal(shouldReconnect("replaced"), false);
  assert.equal(shouldReconnect("ended"), false);
  assert.equal(shouldReconnect("resume_failed"), false);
});

test("storedResumeToken is absent without a code or session", () => {
  assert.equal(storedResumeToken("", () => ({ token: "t" })), null);
  assert.equal(storedResumeToken("ABCD", () => null), null);
  assert.equal(storedResumeToken("ABCD", () => ({ token: "t" })), "t");
});

test("autoResumeToken requires an active room, not a typed code", () => {
  const load = (code: string) => (code === "ABCD" ? { token: "t" } : null);
  assert.equal(autoResumeToken(null, load), null);
  assert.equal(autoResumeToken("", load), null);
  assert.equal(autoResumeToken("ABCD", load), "t");
});

test("a closed socket reconnects after backoff and stops the old ping", (t) => {
  t.mock.timers.enable({ apis: ["setInterval", "setTimeout"] });
  const sockets: FakeSocket[] = [];
  const opened: FakeSocket[] = [];
  const controller = createSocketController({
    connect: () => {
      const socket = new FakeSocket();
      sockets.push(socket);
      return socket;
    },
    startPingInterval,
    reconnectDelayMs: () => 1_000,
    shouldReconnect: () => true,
    onOpen: (socket) => {
      opened.push(socket as FakeSocket);
    },
  });

  controller.start();
  assert.equal(sockets.length, 1);
  sockets[0]!.open();
  assert.equal(opened.length, 1);
  sockets[0]!.close();
  t.mock.timers.tick(999);
  assert.equal(sockets.length, 1);
  t.mock.timers.tick(1);
  assert.equal(sockets.length, 2);
  sockets[1]!.open();
  replyPong(sockets[1]!);
  assert.equal(opened.length, 2);
  t.mock.timers.tick(30_000);
  assert.equal(
    sockets[0]!.sent.filter((entry) => entry === JSON.stringify({ type: "ping" })).length,
    1,
  );
  assert.equal(
    sockets[1]!.sent.filter((entry) => entry === JSON.stringify({ type: "ping" })).length,
    2,
  );
  controller.stop();
});

test("replaced or ended sockets do not reconnect", (t) => {
  t.mock.timers.enable({ apis: ["setInterval", "setTimeout"] });
  let halt: string | null = null;
  const sockets: FakeSocket[] = [];
  const controller = createSocketController({
    connect: () => {
      const socket = new FakeSocket();
      sockets.push(socket);
      return socket;
    },
    startPingInterval,
    reconnectDelayMs: () => 500,
    shouldReconnect: () => shouldReconnect(halt),
    onOpen: () => {},
  });
  controller.start();
  sockets[0]!.open();
  halt = "replaced";
  sockets[0]!.close();
  t.mock.timers.tick(5_000);
  assert.equal(sockets.length, 1);
  controller.stop();
});

test("successive reconnects use a longer delay", (t) => {
  t.mock.timers.enable({ apis: ["setInterval", "setTimeout"] });
  const sockets: FakeSocket[] = [];
  const delays: number[] = [];
  const controller = createSocketController({
    connect: () => {
      const socket = new FakeSocket();
      sockets.push(socket);
      return socket;
    },
    startPingInterval,
    reconnectDelayMs: (attempt) => {
      delays.push(attempt);
      return 100 * (attempt + 1);
    },
    shouldReconnect: () => true,
    onOpen: () => {},
  });
  controller.start();
  sockets[0]!.open();
  sockets[0]!.close();
  t.mock.timers.tick(100);
  assert.equal(sockets.length, 2);
  sockets[1]!.close();
  t.mock.timers.tick(199);
  assert.equal(sockets.length, 2);
  t.mock.timers.tick(1);
  assert.equal(sockets.length, 3);
  assert.deepEqual(delays, [0, 1]);
  controller.stop();
});

test("stop cancels a pending reconnect", (t) => {
  t.mock.timers.enable({ apis: ["setInterval", "setTimeout"] });
  const sockets: FakeSocket[] = [];
  const controller = createSocketController({
    connect: () => {
      const socket = new FakeSocket();
      sockets.push(socket);
      return socket;
    },
    startPingInterval,
    reconnectDelayMs: () => 2_000,
    shouldReconnect: () => true,
    onOpen: () => {},
  });
  controller.start();
  sockets[0]!.open();
  sockets[0]!.close();
  controller.stop();
  t.mock.timers.tick(5_000);
  assert.equal(sockets.length, 1);
});

test("terminalStopReason stops only automatic resume_failed, room_ended, and session_replaced", () => {
  const resumeFailed: ServerMessage = {
    type: "error",
    code: "resume_failed",
    message: "Session expired",
  };
  assert.equal(terminalStopReason({ type: "session_replaced" }, false), "replaced");
  assert.equal(terminalStopReason({ type: "room_ended" }, false), "ended");
  assert.equal(terminalStopReason(resumeFailed, true), "resume_failed");
  assert.equal(terminalStopReason(resumeFailed, false), null);
  assert.equal(terminalStopReason({ type: "server_restarting" }, true), null);
  assert.equal(
    terminalStopReason({ type: "error", code: "room_not_found", message: "gone" }, true),
    null,
  );
});

const terminalMessages: { message: ServerMessage; halt: string }[] = [
  { message: { type: "session_replaced" }, halt: "replaced" },
  { message: { type: "room_ended" }, halt: "ended" },
  {
    message: { type: "error", code: "resume_failed", message: "Session expired" },
    halt: "resume_failed",
  },
];

function pingCount(socket: FakeSocket): number {
  return socket.sent.filter((entry) => entry === JSON.stringify({ type: "ping" })).length;
}

function replyPong(socket: FakeSocket, serverNow = 1): void {
  socket.dispatchEvent(
    new MessageEvent("message", { data: JSON.stringify({ type: "pong", serverNow }) }),
  );
}

test("terminal messages stop the controller, close the socket, stop pings, and prevent reconnects", (t) => {
  t.mock.timers.enable({ apis: ["setInterval", "setTimeout"] });
  for (const { message, halt: expectedHalt } of terminalMessages) {
    const halt = { current: null as string | null };
    const sockets: FakeSocket[] = [];
    const controller = createSocketController({
      connect: () => {
        const socket = new FakeSocket();
        sockets.push(socket);
        return socket;
      },
      startPingInterval,
      reconnectDelayMs: () => 500,
      shouldReconnect: () => shouldReconnect(halt.current),
      onOpen: () => {},
    });
    controller.start();
    sockets[0]!.open();
    assert.equal(pingCount(sockets[0]!), 1);

    const reason = terminalStopReason(message, true);
    assert.equal(reason, expectedHalt);
    halt.current = reason;
    controller.stop();

    assert.equal(sockets[0]!.closed, 1);
    assert.equal(sockets[0]!.readyState, WebSocket.CLOSED);
    t.mock.timers.tick(30_000);
    assert.equal(pingCount(sockets[0]!), 1, `${message.type} should stop pings`);
    t.mock.timers.tick(5_000);
    assert.equal(sockets.length, 1, `${message.type} should not reconnect`);
    sockets[0]!.close();
    controller.start();
    t.mock.timers.tick(5_000);
    assert.equal(sockets.length, 1, `${message.type} should stay stopped after later close`);
  }
});

test("a Join-form resume_failed does not stop the controller", (t) => {
  t.mock.timers.enable({ apis: ["setInterval", "setTimeout"] });
  const halt = { current: null as string | null };
  const sockets: FakeSocket[] = [];
  const controller = createSocketController({
    connect: () => {
      const socket = new FakeSocket();
      sockets.push(socket);
      return socket;
    },
    startPingInterval,
    reconnectDelayMs: () => 500,
    shouldReconnect: () => shouldReconnect(halt.current),
    onOpen: () => {},
  });
  controller.start();
  sockets[0]!.open();
  replyPong(sockets[0]!);
  const reason = terminalStopReason(
    { type: "error", code: "resume_failed", message: "Session expired" },
    false,
  );
  assert.equal(reason, null);
  if (reason) {
    halt.current = reason;
    controller.stop();
  }
  assert.equal(sockets[0]!.closed, 0);
  assert.equal(sockets[0]!.readyState, WebSocket.OPEN);
  t.mock.timers.tick(30_000);
  assert.equal(pingCount(sockets[0]!), 2);
  sockets[0]!.close();
  t.mock.timers.tick(500);
  assert.equal(sockets.length, 2);
  controller.stop();
});

test("server_restarting stays eligible for automatic reconnect", (t) => {
  t.mock.timers.enable({ apis: ["setInterval", "setTimeout"] });
  const halt = { current: null as string | null };
  const sockets: FakeSocket[] = [];
  const controller = createSocketController({
    connect: () => {
      const socket = new FakeSocket();
      sockets.push(socket);
      return socket;
    },
    startPingInterval,
    reconnectDelayMs: () => 500,
    shouldReconnect: () => shouldReconnect(halt.current),
    onOpen: () => {},
  });
  controller.start();
  sockets[0]!.open();
  const reason = terminalStopReason({ type: "server_restarting" }, true);
  assert.equal(reason, null);
  if (reason) {
    halt.current = reason;
    controller.stop();
  }
  sockets[0]!.close();
  t.mock.timers.tick(500);
  assert.equal(sockets.length, 2);
  controller.stop();
});
