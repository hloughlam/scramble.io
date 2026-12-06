import assert from "node:assert/strict";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { WebSocket } from "ws";
import { parseServerMessage, type ServerMessage } from "../shared/protocol.js";
import { createRuntime, listen } from "./runtime.js";

async function waitFor(
  inbox: ServerMessage[],
  type: ServerMessage["type"],
): Promise<ServerMessage> {
  const existing = inbox.find((message) => message.type === type);
  if (existing) {
    return existing;
  }
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`timed out waiting for ${type}`));
    }, 2000);
    const check = setInterval(() => {
      const message = inbox.find((entry) => entry.type === type);
      if (message) {
        clearInterval(check);
        clearTimeout(timer);
        resolve(message);
      }
    }, 10);
  });
}

function connect(port: number): { socket: WebSocket; inbox: ServerMessage[] } {
  const socket = new WebSocket(`ws://127.0.0.1:${port}/ws`);
  const inbox: ServerMessage[] = [];
  socket.on("message", (data) => {
    const message = parseServerMessage(String(data));
    if (message) {
      inbox.push(message);
    }
  });
  return { socket, inbox };
}

test("newest tab replaces the older connection for the same session", async () => {
  const runtime = createRuntime();
  const server = listen(runtime, 0, "127.0.0.1");
  await once(server, "listening");
  const port = (server.address() as AddressInfo).port;

  try {
    const first = connect(port);
    await once(first.socket, "open");
    await waitFor(first.inbox, "connected");
    first.socket.send(JSON.stringify({ type: "create_room", nickname: "Ada" }));
    const granted = await waitFor(first.inbox, "session_granted");
    assert.equal(granted.type, "session_granted");
    if (granted.type !== "session_granted") {
      return;
    }

    const second = connect(port);
    await once(second.socket, "open");
    second.socket.send(JSON.stringify({ type: "resume", token: granted.token }));
    await waitFor(second.inbox, "room_snapshot");
    const replaced = await waitFor(first.inbox, "session_replaced");
    assert.equal(replaced.type, "session_replaced");
    second.socket.close();
  } finally {
    runtime.closeAll();
    server.close();
  }
});
