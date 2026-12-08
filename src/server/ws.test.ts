import assert from "node:assert/strict";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { WebSocket } from "ws";
import { IDLE_ROOM_MS } from "../shared/constants.js";
import { parseServerMessage, type ServerMessage } from "../shared/protocol.js";
import { createFakeClock } from "./clock.js";
import { createRuntime, listen } from "./runtime.js";

async function waitFor(
  inbox: ServerMessage[],
  type: ServerMessage["type"],
  from = 0,
): Promise<ServerMessage> {
  const existing = inbox.slice(from).find((message) => message.type === type);
  if (existing) {
    return existing;
  }
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`timed out waiting for ${type}`));
    }, 2000);
    const check = setInterval(() => {
      const message = inbox.slice(from).find((entry) => entry.type === type);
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

test("a bound socket cannot resume another player's session", async () => {
  const runtime = createRuntime();
  const server = listen(runtime, 0, "127.0.0.1");
  await once(server, "listening");
  const port = (server.address() as AddressInfo).port;

  try {
    const ada = connect(port);
    await once(ada.socket, "open");
    await waitFor(ada.inbox, "connected");
    ada.socket.send(JSON.stringify({ type: "create_room", nickname: "Ada" }));
    const adaGranted = await waitFor(ada.inbox, "session_granted");
    assert.equal(adaGranted.type, "session_granted");
    if (adaGranted.type !== "session_granted") {
      return;
    }
    await waitFor(ada.inbox, "room_snapshot");

    const blair = connect(port);
    await once(blair.socket, "open");
    await waitFor(blair.inbox, "connected");
    blair.socket.send(
      JSON.stringify({ type: "join_room", code: adaGranted.code, nickname: "Blair" }),
    );
    const blairGranted = await waitFor(blair.inbox, "session_granted");
    assert.equal(blairGranted.type, "session_granted");
    if (blairGranted.type !== "session_granted") {
      return;
    }
    await waitFor(blair.inbox, "room_snapshot");

    const adaBefore = ada.inbox.length;
    const blairBefore = blair.inbox.length;
    ada.socket.send(JSON.stringify({ type: "resume", token: blairGranted.token }));
    const rejected = await waitFor(ada.inbox, "error", adaBefore);
    assert.equal(rejected.type, "error");
    if (rejected.type === "error") {
      assert.equal(rejected.code, "already_in_room");
    }
    assert.equal(
      ada.inbox.slice(adaBefore).some((message) => message.type === "session_replaced"),
      false,
    );
    assert.equal(
      blair.inbox.slice(blairBefore).some((message) => message.type === "session_replaced"),
      false,
    );

    const afterReject = ada.inbox.length;
    ada.socket.send(JSON.stringify({ type: "start_game" }));
    const started = await waitFor(ada.inbox, "room_snapshot", afterReject);
    assert.equal(started.type, "room_snapshot");
    if (started.type === "room_snapshot") {
      assert.equal(started.you.playerId, adaGranted.playerId);
      assert.equal(started.room.hostPlayerId, adaGranted.playerId);
      assert.equal(started.room.phase, "playing");
      const adaView = started.room.players.find(
        (player) => player.playerId === adaGranted.playerId,
      );
      const blairView = started.room.players.find(
        (player) => player.playerId === blairGranted.playerId,
      );
      assert.equal(adaView?.connected, true);
      assert.equal(blairView?.connected, true);
    }

    const takeover = connect(port);
    await once(takeover.socket, "open");
    takeover.socket.send(JSON.stringify({ type: "resume", token: blairGranted.token }));
    await waitFor(takeover.inbox, "room_snapshot");
    const replaced = await waitFor(blair.inbox, "session_replaced");
    assert.equal(replaced.type, "session_replaced");
    takeover.socket.close();
  } finally {
    runtime.closeAll();
    server.close();
  }
});

test("first correct guess scores and playing snapshots omit the answer", async () => {
  const runtime = createRuntime(undefined, () => ({
    id: "dont-panic",
    answerDisplay: "Don't Panic",
  }));
  const server = listen(runtime, 0, "127.0.0.1");
  await once(server, "listening");
  const port = (server.address() as AddressInfo).port;

  try {
    const ada = connect(port);
    await once(ada.socket, "open");
    await waitFor(ada.inbox, "connected");
    ada.socket.send(JSON.stringify({ type: "create_room", nickname: "Ada" }));
    const granted = await waitFor(ada.inbox, "session_granted");
    assert.equal(granted.type, "session_granted");
    if (granted.type !== "session_granted") {
      return;
    }
    await waitFor(ada.inbox, "room_snapshot");

    const blair = connect(port);
    await once(blair.socket, "open");
    blair.socket.send(
      JSON.stringify({ type: "join_room", code: granted.code, nickname: "Blair" }),
    );
    await waitFor(blair.inbox, "session_granted");
    await waitFor(blair.inbox, "room_snapshot");

    const beforeStart = ada.inbox.length;
    ada.socket.send(JSON.stringify({ type: "start_game" }));
    const playing = await waitFor(ada.inbox, "room_snapshot", beforeStart);
    assert.equal(playing.type, "room_snapshot");
    if (playing.type === "room_snapshot") {
      assert.equal(playing.room.phase, "playing");
      assert.equal(playing.you.canGuess, true);
      assert.equal("answerDisplay" in playing.room, false);
      assert.equal("answer" in playing.room, false);
      assert.ok(playing.room.letters);
    }

    const beforeGuess = ada.inbox.length;
    ada.socket.send(JSON.stringify({ type: "submit_guess", text: "Don't Panic" }));
    const afterGuess = await waitFor(ada.inbox, "room_snapshot", beforeGuess);
    assert.equal(afterGuess.type, "room_snapshot");
    if (afterGuess.type === "room_snapshot") {
      if (afterGuess.room.phase === "revealing") {
        assert.equal(afterGuess.room.winnerPlayerId, granted.playerId);
        assert.equal(afterGuess.room.answerDisplay, "Don't Panic");
        const adaView = afterGuess.room.players.find(
          (player) => player.playerId === granted.playerId,
        );
        assert.equal(adaView?.score, 1);
      } else {
        assert.equal(afterGuess.room.phase, "playing");
        assert.equal(afterGuess.you.canGuess, false);
      }
    }
  } finally {
    runtime.closeAll();
    server.close();
  }
});

test("stopAccepting refuses new rooms on existing sockets", async () => {
  const runtime = createRuntime();
  const server = listen(runtime, 0, "127.0.0.1");
  await once(server, "listening");
  const port = (server.address() as AddressInfo).port;

  try {
    const client = connect(port);
    await once(client.socket, "open");
    await waitFor(client.inbox, "connected");
    runtime.stopAccepting();
    const before = client.inbox.length;
    client.socket.send(JSON.stringify({ type: "create_room", nickname: "Ada" }));
    const message = await waitFor(client.inbox, "server_restarting", before);
    assert.equal(message.type, "server_restarting");
  } finally {
    runtime.closeAll();
    server.close();
  }
});

test("ping does not reset idle expiry", async () => {
  const clock = createFakeClock(1_000);
  const runtime = createRuntime(clock, () => ({
    id: "dont-panic",
    answerDisplay: "Don't Panic",
  }));
  const server = listen(runtime, 0, "127.0.0.1");
  await once(server, "listening");
  const port = (server.address() as AddressInfo).port;

  try {
    const ada = connect(port);
    await once(ada.socket, "open");
    await waitFor(ada.inbox, "connected");
    ada.socket.send(JSON.stringify({ type: "create_room", nickname: "Ada" }));
    const granted = await waitFor(ada.inbox, "session_granted");
    assert.equal(granted.type, "session_granted");
    if (granted.type !== "session_granted") {
      return;
    }
    await waitFor(ada.inbox, "room_snapshot");

    const blair = connect(port);
    await once(blair.socket, "open");
    blair.socket.send(
      JSON.stringify({ type: "join_room", code: granted.code, nickname: "Blair" }),
    );
    await waitFor(blair.inbox, "session_granted");
    await waitFor(blair.inbox, "room_snapshot");

    const beforeStart = ada.inbox.length;
    ada.socket.send(JSON.stringify({ type: "start_game" }));
    const playing = await waitFor(ada.inbox, "room_snapshot", beforeStart);
    assert.equal(playing.type, "room_snapshot");
    if (playing.type === "room_snapshot") {
      assert.equal(playing.room.phase, "playing");
    }

    clock.advance(IDLE_ROOM_MS - 1);
    const beforePing = ada.inbox.length;
    ada.socket.send(JSON.stringify({ type: "ping" }));
    const pong = await waitFor(ada.inbox, "pong", beforePing);
    assert.equal(pong.type, "pong");
    clock.advance(1);
    const ended = await waitFor(ada.inbox, "room_ended", beforePing);
    assert.equal(ended.type, "room_ended");
  } finally {
    runtime.closeAll();
    server.close();
  }
});

test("start_game applies unsaved lobby settings", async () => {
  const runtime = createRuntime();
  const server = listen(runtime, 0, "127.0.0.1");
  await once(server, "listening");
  const port = (server.address() as AddressInfo).port;

  try {
    const ada = connect(port);
    await once(ada.socket, "open");
    await waitFor(ada.inbox, "connected");
    ada.socket.send(JSON.stringify({ type: "create_room", nickname: "Ada" }));
    const granted = await waitFor(ada.inbox, "session_granted");
    assert.equal(granted.type, "session_granted");
    if (granted.type !== "session_granted") {
      return;
    }
    await waitFor(ada.inbox, "room_snapshot");

    const blair = connect(port);
    await once(blair.socket, "open");
    blair.socket.send(
      JSON.stringify({ type: "join_room", code: granted.code, nickname: "Blair" }),
    );
    await waitFor(blair.inbox, "session_granted");
    await waitFor(blair.inbox, "room_snapshot");

    const beforeInvalid = ada.inbox.length;
    ada.socket.send(
      JSON.stringify({
        type: "start_game",
        roundCount: 8,
        contentMode: "category",
        categoryId: null,
      }),
    );
    const rejected = await waitFor(ada.inbox, "error", beforeInvalid);
    assert.equal(rejected.type, "error");
    if (rejected.type === "error") {
      assert.equal(rejected.code, "invalid_settings");
    }

    const beforeStart = ada.inbox.length;
    ada.socket.send(
      JSON.stringify({
        type: "start_game",
        roundCount: 2,
        contentMode: "category",
        categoryId: "bathroom",
      }),
    );
    const playing = await waitFor(ada.inbox, "room_snapshot", beforeStart);
    assert.equal(playing.type, "room_snapshot");
    if (playing.type === "room_snapshot") {
      assert.equal(playing.room.phase, "playing");
      assert.equal(playing.room.roundCount, 2);
      assert.equal(playing.room.contentMode, "category");
      assert.equal(playing.room.categoryId, "bathroom");
    }
  } finally {
    runtime.closeAll();
    server.close();
  }
});
