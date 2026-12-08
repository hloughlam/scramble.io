import { randomBytes, randomUUID } from "node:crypto";
import {
  CODE_ALPHABET,
  CODE_LENGTH,
  RETIRED_CODE_HOLD_MS,
} from "../shared/constants.js";
import { normalizeRoomCode } from "../shared/normalize.js";
import type { ContentMode, ErrorCode } from "../shared/protocol.js";
import type { Clock } from "./clock.js";
import {
  createPromptSampler,
  loadCatalog,
  type Catalog,
  type Prompt,
} from "./content.js";
import { createHostPlayer, Room, type RoomResult } from "./room.js";
import type { SessionStore } from "./sessions.js";

export type JoinResult = {
  room: Room;
  playerId: string;
  token: string;
  code: string;
};

type RoomsHooks = {
  clock: Clock;
  sessions: SessionStore;
  emitTo: (playerId: string, message: import("../shared/protocol.js").ServerMessage) => void;
  catalog?: Catalog;
  nextPrompt?: (
    usedIds: readonly string[],
    mode: ContentMode,
    categoryId: string | null,
  ) => Prompt;
};

function fail(code: ErrorCode, message: string): RoomResult<never> {
  return { ok: false, code, message };
}

export class RoomRegistry {
  private readonly rooms = new Map<string, Room>();
  private readonly roomsByCode = new Map<string, Room>();
  private readonly playerRoom = new Map<string, string>();
  private readonly retiredCodes = new Map<string, number>();
  private readonly clock: Clock;
  private readonly sessions: SessionStore;
  private readonly emitTo: RoomsHooks["emitTo"];
  private readonly catalog: Catalog;
  private readonly nextPrompt: (
    usedIds: readonly string[],
    mode: ContentMode,
    categoryId: string | null,
  ) => Prompt;

  constructor(hooks: RoomsHooks) {
    this.clock = hooks.clock;
    this.sessions = hooks.sessions;
    this.emitTo = hooks.emitTo;
    this.catalog = hooks.catalog ?? loadCatalog();
    const sampler = createPromptSampler(this.catalog);
    this.nextPrompt =
      hooks.nextPrompt ??
      ((usedIds, mode, categoryId) => sampler.next(usedIds, mode, categoryId));
  }

  getByPlayer(playerId: string): Room | undefined {
    const roomId = this.playerRoom.get(playerId);
    return roomId ? this.rooms.get(roomId) : undefined;
  }

  create(nickname: string): RoomResult<JoinResult> {
    const playerId = randomUUID();
    const host = createHostPlayer(playerId, nickname, this.clock.now());
    if (!host.ok) {
      return host;
    }
    const code = this.allocateCode();
    const id = randomUUID();
    const room = new Room(id, code, host.value, {
      clock: this.clock,
      emitTo: this.emitTo,
      onExpire: () => {
        this.retire(room);
      },
      onPlayerRemoved: (removedId) => {
        this.playerRoom.delete(removedId);
        this.sessions.revokeByPlayer(removedId);
      },
      catalog: this.catalog,
      nextPrompt: this.nextPrompt,
    });
    this.rooms.set(id, room);
    this.roomsByCode.set(code, room);
    this.playerRoom.set(playerId, id);
    const token = this.sessions.issue(id, playerId);
    return { ok: true, value: { room, playerId, token, code } };
  }

  join(code: string, nickname: string): RoomResult<JoinResult> {
    const room = this.roomsByCode.get(normalizeRoomCode(code));
    if (!room) {
      return fail("room_not_found", "No room uses that code.");
    }
    const playerId = randomUUID();
    const joined = room.join(playerId, nickname);
    if (!joined.ok) {
      return joined;
    }
    this.playerRoom.set(playerId, room.id);
    const token = this.sessions.issue(room.id, playerId);
    return { ok: true, value: { room, playerId, token, code: room.code } };
  }

  resume(token: string): RoomResult<JoinResult> {
    const session = this.sessions.lookup(token);
    if (!session) {
      return fail("resume_failed", "This session can no longer rejoin.");
    }
    const room = this.rooms.get(session.roomId);
    if (!room) {
      this.sessions.revokeByPlayer(session.playerId);
      return fail("resume_failed", "This session can no longer rejoin.");
    }
    const reconnected = room.onReconnect(session.playerId);
    if (!reconnected.ok) {
      return reconnected;
    }
    this.playerRoom.set(session.playerId, room.id);
    return {
      ok: true,
      value: {
        room,
        playerId: session.playerId,
        token,
        code: room.code,
      },
    };
  }

  disconnect(playerId: string): void {
    this.getByPlayer(playerId)?.onDisconnect(playerId);
  }

  private allocateCode(): string {
    this.sweepRetired();
    let length = CODE_LENGTH;
    for (let attempt = 0; attempt < 24; attempt++) {
      if (attempt === 12) {
        length = CODE_LENGTH + 1;
      }
      const code = randomCode(length);
      if (!this.codeUnavailable(code)) {
        return code;
      }
    }
    throw new Error("Unable to allocate a room code");
  }

  codeUnavailable(code: string): boolean {
    this.sweepRetired();
    return this.roomsByCode.has(code) || this.retiredCodes.has(code);
  }

  retireForTests(code: string): void {
    this.retiredCodes.set(code, this.clock.now());
  }

  private retire(room: Room): void {
    this.rooms.delete(room.id);
    this.roomsByCode.delete(room.code);
    this.retiredCodes.set(room.code, this.clock.now());
    this.sessions.revokeByRoom(room.id);
    for (const [playerId, roomId] of this.playerRoom) {
      if (roomId === room.id) {
        this.playerRoom.delete(playerId);
      }
    }
  }

  private sweepRetired(): void {
    const now = this.clock.now();
    for (const [code, retiredAt] of this.retiredCodes) {
      if (now - retiredAt >= RETIRED_CODE_HOLD_MS) {
        this.retiredCodes.delete(code);
      }
    }
  }
}

function randomCode(length: number): string {
  const bytes = randomBytes(length);
  let code = "";
  for (const byte of bytes) {
    code += CODE_ALPHABET[byte % CODE_ALPHABET.length];
  }
  return code;
}
