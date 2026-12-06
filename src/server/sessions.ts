import { randomBytes } from "node:crypto";

export type Session = {
  token: string;
  roomId: string;
  playerId: string;
};

export class SessionStore {
  private readonly byToken = new Map<string, Session>();
  private readonly byPlayer = new Map<string, string>();

  issue(roomId: string, playerId: string): string {
    this.revokeByPlayer(playerId);
    const token = randomBytes(32).toString("base64url");
    this.byToken.set(token, { token, roomId, playerId });
    this.byPlayer.set(playerId, token);
    return token;
  }

  lookup(token: string): Session | undefined {
    return this.byToken.get(token);
  }

  revokeByPlayer(playerId: string): void {
    const token = this.byPlayer.get(playerId);
    if (token) {
      this.byToken.delete(token);
      this.byPlayer.delete(playerId);
    }
  }

  revokeByRoom(roomId: string): void {
    for (const [token, session] of this.byToken) {
      if (session.roomId === roomId) {
        this.byToken.delete(token);
        this.byPlayer.delete(session.playerId);
      }
    }
  }
}
