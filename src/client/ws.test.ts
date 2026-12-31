import assert from "node:assert/strict";
import { test } from "node:test";
import { PING_INTERVAL_MS, PONG_TIMEOUT_MS, startPingInterval } from "./ws.js";

class FakeSocket extends EventTarget {
  readyState: typeof WebSocket.CONNECTING | typeof WebSocket.OPEN | typeof WebSocket.CLOSED =
    WebSocket.CONNECTING;
  sent: string[] = [];

  send(data: string): void {
    this.sent.push(data);
  }

  open(): void {
    this.readyState = WebSocket.OPEN;
    this.dispatchEvent(new Event("open"));
  }

  close(): void {
    this.readyState = WebSocket.CLOSED;
    this.dispatchEvent(new Event("close"));
  }

  fail(): void {
    this.dispatchEvent(new Event("error"));
    this.readyState = WebSocket.CLOSED;
    this.dispatchEvent(new Event("close"));
  }
}

function pingCount(socket: FakeSocket): number {
  return socket.sent.filter((entry) => entry === JSON.stringify({ type: "ping" })).length;
}

test("no ping is sent before the socket opens", (t) => {
  t.mock.timers.enable({ apis: ["setInterval", "setTimeout"] });
  const socket = new FakeSocket();
  startPingInterval(socket);
  t.mock.timers.tick(PING_INTERVAL_MS * 2);
  assert.equal(pingCount(socket), 0);
});

test("a connected client sends a ping every 30 seconds", (t) => {
  t.mock.timers.enable({ apis: ["setInterval", "setTimeout"] });
  const socket = new FakeSocket();
  startPingInterval(socket);
  socket.open();
  assert.equal(pingCount(socket), 1);
  t.mock.timers.tick(PING_INTERVAL_MS - 1);
  assert.equal(pingCount(socket), 1);
  t.mock.timers.tick(1);
  assert.equal(pingCount(socket), 2);
  t.mock.timers.tick(PING_INTERVAL_MS);
  assert.equal(pingCount(socket), 3);
});

test("the ping interval stops after socket closure", (t) => {
  t.mock.timers.enable({ apis: ["setInterval", "setTimeout"] });
  const socket = new FakeSocket();
  startPingInterval(socket);
  socket.open();
  assert.equal(pingCount(socket), 1);
  socket.close();
  t.mock.timers.tick(PING_INTERVAL_MS * 2);
  assert.equal(pingCount(socket), 1);
});

test("the ping interval stops after a socket error", (t) => {
  t.mock.timers.enable({ apis: ["setInterval", "setTimeout"] });
  const socket = new FakeSocket();
  startPingInterval(socket);
  socket.open();
  assert.equal(pingCount(socket), 1);
  socket.fail();
  t.mock.timers.tick(PING_INTERVAL_MS * 2);
  assert.equal(pingCount(socket), 1);
});

test("a missing pong within 10s reports the socket stale", (t) => {
  t.mock.timers.enable({ apis: ["setInterval", "setTimeout"] });
  const socket = new FakeSocket();
  let timedOut = 0;
  startPingInterval(socket, () => {
    timedOut += 1;
  });
  socket.open();
  t.mock.timers.tick(PONG_TIMEOUT_MS - 1);
  assert.equal(timedOut, 0);
  t.mock.timers.tick(1);
  assert.equal(timedOut, 1);
  t.mock.timers.tick(PONG_TIMEOUT_MS);
  assert.equal(timedOut, 1);
  assert.equal(pingCount(socket), 1);
});

test("a pong within 10s keeps the ping interval alive", (t) => {
  t.mock.timers.enable({ apis: ["setInterval", "setTimeout"] });
  const socket = new FakeSocket();
  let timedOut = 0;
  startPingInterval(socket, () => {
    timedOut += 1;
  });
  socket.open();
  socket.dispatchEvent(
    new MessageEvent("message", { data: JSON.stringify({ type: "pong", serverNow: 1 }) }),
  );
  t.mock.timers.tick(PONG_TIMEOUT_MS);
  assert.equal(timedOut, 0);
  t.mock.timers.tick(PING_INTERVAL_MS - PONG_TIMEOUT_MS);
  assert.equal(pingCount(socket), 2);
});

test("replacing a socket does not leave the old interval running", (t) => {
  t.mock.timers.enable({ apis: ["setInterval", "setTimeout"] });
  const previous = new FakeSocket();
  const next = new FakeSocket();
  const stopPrevious = startPingInterval(previous);
  previous.open();
  assert.equal(pingCount(previous), 1);

  startPingInterval(next);
  next.open();
  assert.equal(pingCount(next), 1);
  stopPrevious();

  t.mock.timers.tick(PING_INTERVAL_MS);
  assert.equal(pingCount(previous), 1);
  assert.equal(pingCount(next), 2);
});
