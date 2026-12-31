import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { EventEmitter, once } from "node:events";
import net, { type AddressInfo, type Socket as TcpSocket } from "node:net";
import { test } from "node:test";
import { WebSocket } from "ws";
import { IDLE_ROOM_MS } from "../shared/constants.js";
import { parseServerMessage, type ServerMessage } from "../shared/protocol.js";
import { createFakeClock } from "./clock.js";
import { createRuntime, listen } from "./runtime.js";

const MAX_WS_PAYLOAD_BYTES = 4096;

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

test("an unmasked frame kills only that socket; others keep playing", async () => {
  const runtime = createRuntime(undefined, () => ({
    id: "dont-panic",
    answerDisplay: "Don't Panic",
  }));
  const server = listen(runtime, 0, "127.0.0.1");
  await once(server, "listening");
  const port = (server.address() as AddressInfo).port;
  const stray = captureProcessErrors();
  const logs = captureErrorLogs();

  try {
    const { ada, blair } = await twoPlayersPlaying(port);
    const attacker = await rawUpgrade(port);
    attacker.write(Buffer.from([0x81, 0x01, 0x41]));
    await waitClosed(attacker);

    assert.equal(stray.errors.length, 0, stray.errors[0]?.stack ?? "process error");
    assert.match(logs.lines.join("\n"), /WS_ERR_EXPECTED_MASK/);
    assert.equal(
      logs.lines.some((line) => /0x81|session|token/i.test(line)),
      false,
    );
    await assertHealthAndGuess(port, ada, blair);
  } finally {
    stray.restore();
    logs.restore();
    runtime.closeAll();
    server.close();
  }
});

test("an oversized message closes only the sender; others keep playing", async () => {
  const runtime = createRuntime(undefined, () => ({
    id: "dont-panic",
    answerDisplay: "Don't Panic",
  }));
  const server = listen(runtime, 0, "127.0.0.1");
  await once(server, "listening");
  const port = (server.address() as AddressInfo).port;
  const stray = captureProcessErrors();
  const logs = captureErrorLogs();

  try {
    const { ada, blair } = await twoPlayersPlaying(port);
    const attacker = connect(port);
    attacker.socket.on("error", () => {});
    await once(attacker.socket, "open");
    attacker.socket.send("x".repeat(MAX_WS_PAYLOAD_BYTES + 1));
    await waitClosed(attacker.socket);

    assert.equal(stray.errors.length, 0, stray.errors[0]?.stack ?? "process error");
    assert.match(logs.lines.join("\n"), /WS_ERR_UNSUPPORTED_MESSAGE_LENGTH/);
    assert.equal(
      logs.lines.some((line) => line.includes("x".repeat(32))),
      false,
    );
    await assertHealthAndGuess(port, ada, blair);
  } finally {
    stray.restore();
    logs.restore();
    runtime.closeAll();
    server.close();
  }
});

test("a player's malformed frame disconnects them and they can resume within 45s", async () => {
  const runtime = createRuntime(undefined, () => ({
    id: "dont-panic",
    answerDisplay: "Don't Panic",
  }));
  const server = listen(runtime, 0, "127.0.0.1");
  await once(server, "listening");
  const port = (server.address() as AddressInfo).port;
  const stray = captureProcessErrors();
  const logs = captureErrorLogs();

  try {
    const ada = await openRawWs(port);
    await waitFor(ada.inbox, "connected");
    ada.sendJson({ type: "create_room", nickname: "Ada" });
    const granted = await waitFor(ada.inbox, "session_granted");
    assert.equal(granted.type, "session_granted");
    if (granted.type !== "session_granted") {
      throw new Error("expected session_granted");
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
    ada.sendJson({ type: "start_game" });
    const playing = await waitFor(ada.inbox, "room_snapshot", beforeStart);
    assert.equal(playing.type, "room_snapshot");
    if (playing.type === "room_snapshot") {
      assert.equal(playing.room.phase, "playing");
    }
    await waitFor(blair.inbox, "room_snapshot");

    const blairBeforeDrop = blair.inbox.length;
    ada.sendRaw(Buffer.from([0x81, 0x01, 0x41]));
    await waitClosed(ada.socket);

    assert.equal(stray.errors.length, 0, stray.errors[0]?.stack ?? "process error");
    assert.match(logs.lines.join("\n"), /WS_ERR_EXPECTED_MASK/);
    assert.equal(
      logs.lines.some((line) => line.includes(granted.token)),
      false,
    );

    const dropped = await waitFor(blair.inbox, "room_snapshot", blairBeforeDrop);
    assert.equal(dropped.type, "room_snapshot");
    if (dropped.type === "room_snapshot") {
      const adaView = dropped.room.players.find(
        (player) => player.playerId === granted.playerId,
      );
      assert.equal(adaView?.connected, false);
    }

    const resumed = connect(port);
    await once(resumed.socket, "open");
    const blairBeforeResume = blair.inbox.length;
    resumed.socket.send(JSON.stringify({ type: "resume", token: granted.token }));
    const adaBack = await waitFor(resumed.inbox, "room_snapshot");
    assert.equal(adaBack.type, "room_snapshot");
    if (adaBack.type === "room_snapshot") {
      assert.equal(adaBack.you.playerId, granted.playerId);
      const adaView = adaBack.room.players.find(
        (player) => player.playerId === granted.playerId,
      );
      assert.equal(adaView?.connected, true);
    }
    const blairSawResume = await waitFor(blair.inbox, "room_snapshot", blairBeforeResume);
    assert.equal(blairSawResume.type, "room_snapshot");
    if (blairSawResume.type === "room_snapshot") {
      const adaView = blairSawResume.room.players.find(
        (player) => player.playerId === granted.playerId,
      );
      assert.equal(adaView?.connected, true);
    }
  } finally {
    stray.restore();
    logs.restore();
    runtime.closeAll();
    server.close();
  }
});

type PlayingPair = {
  ada: ReturnType<typeof connect>;
  blair: ReturnType<typeof connect>;
};

async function twoPlayersPlaying(port: number): Promise<PlayingPair> {
  const ada = connect(port);
  await once(ada.socket, "open");
  await waitFor(ada.inbox, "connected");
  ada.socket.send(JSON.stringify({ type: "create_room", nickname: "Ada" }));
  const granted = await waitFor(ada.inbox, "session_granted");
  assert.equal(granted.type, "session_granted");
  if (granted.type !== "session_granted") {
    throw new Error("expected session_granted");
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
  await waitFor(blair.inbox, "room_snapshot");
  return { ada, blair };
}

async function assertHealthAndGuess(
  port: number,
  ada: ReturnType<typeof connect>,
  blair: ReturnType<typeof connect>,
): Promise<void> {
  const response = await fetch(`http://127.0.0.1:${port}/health`);
  assert.equal(response.status, 200);

  const adaBefore = ada.inbox.length;
  const blairBefore = blair.inbox.length;
  ada.socket.send(JSON.stringify({ type: "submit_guess", text: "Don't Panic" }));
  const adaAfter = await waitFor(ada.inbox, "room_snapshot", adaBefore);
  const blairAfter = await waitFor(blair.inbox, "room_snapshot", blairBefore);
  assert.equal(adaAfter.type, "room_snapshot");
  assert.equal(blairAfter.type, "room_snapshot");
}

function captureProcessErrors(): { errors: Error[]; restore: () => void } {
  const errors: Error[] = [];
  const onUncaught = (error: Error) => {
    errors.push(error);
  };
  const onRejection = (reason: unknown) => {
    errors.push(reason instanceof Error ? reason : new Error(String(reason)));
  };
  process.on("uncaughtException", onUncaught);
  process.on("unhandledRejection", onRejection);
  return {
    errors,
    restore() {
      process.off("uncaughtException", onUncaught);
      process.off("unhandledRejection", onRejection);
    },
  };
}

function captureErrorLogs(): { lines: string[]; restore: () => void } {
  const lines: string[] = [];
  const original = console.error;
  console.error = (...args: unknown[]) => {
    lines.push(args.map(String).join(" "));
  };
  return {
    lines,
    restore() {
      console.error = original;
    },
  };
}

async function waitClosed(socket: EventEmitter): Promise<void> {
  await Promise.race([
    once(socket, "close"),
    new Promise<never>((_, reject) => {
      setTimeout(() => reject(new Error("socket did not close")), 2000);
    }),
  ]);
}

async function rawUpgrade(port: number): Promise<TcpSocket> {
  const socket = net.connect({ host: "127.0.0.1", port });
  socket.on("error", () => {});
  await once(socket, "connect");
  const key = randomBytes(16).toString("base64");
  socket.write(
    `GET /ws HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\n\r\n`,
  );
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("upgrade timeout")), 2000);
    let buf = Buffer.alloc(0);
    const onData = (chunk: Buffer) => {
      buf = Buffer.concat([buf, chunk]);
      const idx = buf.indexOf("\r\n\r\n");
      if (idx === -1) {
        return;
      }
      clearTimeout(timer);
      socket.off("data", onData);
      const header = buf.subarray(0, idx).toString("utf8");
      if (!header.includes(" 101 ")) {
        reject(new Error(`upgrade failed: ${header.split("\r\n")[0]}`));
        return;
      }
      resolve();
    };
    socket.on("data", onData);
  });
  return socket;
}

type RawWs = {
  socket: TcpSocket;
  inbox: ServerMessage[];
  sendJson: (message: unknown) => void;
  sendRaw: (bytes: Buffer) => void;
};

async function openRawWs(port: number): Promise<RawWs> {
  const socket = net.connect({ host: "127.0.0.1", port });
  socket.on("error", () => {});
  await once(socket, "connect");
  const key = randomBytes(16).toString("base64");
  socket.write(
    `GET /ws HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\n\r\n`,
  );

  let upgraded = false;
  let headerBuf = Buffer.alloc(0);
  const inbox: ServerMessage[] = [];
  let frameBuf = Buffer.alloc(0);

  function pushFrames(chunk: Buffer): void {
    frameBuf = Buffer.concat([frameBuf, chunk]);
    while (frameBuf.length >= 2) {
      const opcode = frameBuf[0]! & 0x0f;
      const masked = (frameBuf[1]! & 0x80) !== 0;
      let length = frameBuf[1]! & 0x7f;
      let offset = 2;
      if (length === 126) {
        if (frameBuf.length < 4) {
          return;
        }
        length = frameBuf.readUInt16BE(2);
        offset = 4;
      } else if (length === 127) {
        if (frameBuf.length < 10) {
          return;
        }
        length = Number(frameBuf.readBigUInt64BE(2));
        offset = 10;
      }
      const maskLength = masked ? 4 : 0;
      if (frameBuf.length < offset + maskLength + length) {
        return;
      }
      let payload = frameBuf.subarray(offset + maskLength, offset + maskLength + length);
      if (masked) {
        const mask = frameBuf.subarray(offset, offset + 4);
        payload = Buffer.from(payload);
        for (let i = 0; i < payload.length; i++) {
          payload[i]! ^= mask[i % 4]!;
        }
      }
      frameBuf = frameBuf.subarray(offset + maskLength + length);
      if (opcode === 1) {
        const message = parseServerMessage(payload.toString("utf8"));
        if (message) {
          inbox.push(message);
        }
      }
    }
  }

  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("upgrade timeout")), 2000);
    const onData = (chunk: Buffer) => {
      if (upgraded) {
        pushFrames(chunk);
        return;
      }
      headerBuf = Buffer.concat([headerBuf, chunk]);
      const idx = headerBuf.indexOf("\r\n\r\n");
      if (idx === -1) {
        return;
      }
      clearTimeout(timer);
      const header = headerBuf.subarray(0, idx).toString("utf8");
      if (!header.includes(" 101 ")) {
        socket.off("data", onData);
        reject(new Error(`upgrade failed: ${header.split("\r\n")[0]}`));
        return;
      }
      upgraded = true;
      pushFrames(headerBuf.subarray(idx + 4));
      resolve();
    };
    socket.on("data", onData);
  });

  return {
    socket,
    inbox,
    sendJson(message: unknown) {
      socket.write(encodeMaskedText(JSON.stringify(message)));
    },
    sendRaw(bytes: Buffer) {
      socket.write(bytes);
    },
  };
}

function encodeMaskedText(text: string): Buffer {
  const payload = Buffer.from(text, "utf8");
  const mask = randomBytes(4);
  const masked = Buffer.alloc(payload.length);
  for (let i = 0; i < payload.length; i++) {
    masked[i] = payload[i]! ^ mask[i % 4]!;
  }
  let header: Buffer;
  if (payload.length < 126) {
    header = Buffer.from([0x81, 0x80 | payload.length]);
  } else if (payload.length < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x81;
    header[1] = 0x80 | 126;
    header.writeUInt16BE(payload.length, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x81;
    header[1] = 0x80 | 127;
    header.writeBigUInt64BE(BigInt(payload.length), 2);
  }
  return Buffer.concat([header, mask, masked]);
}
