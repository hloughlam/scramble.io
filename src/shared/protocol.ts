export type ClientMessage = {
  type: "ping";
};

export type ServerMessage =
  | { type: "connected" }
  | { type: "pong"; serverNow: number }
  | { type: "server_restarting" };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

export function parseClientMessage(raw: string): ClientMessage | null {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(value) || value.type !== "ping") {
    return null;
  }
  return { type: "ping" };
}

export function parseServerMessage(raw: string): ServerMessage | null {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(value) || typeof value.type !== "string") {
    return null;
  }
  if (value.type === "connected" || value.type === "server_restarting") {
    return { type: value.type };
  }
  if (value.type === "pong" && typeof value.serverNow === "number") {
    return { type: "pong", serverNow: value.serverNow };
  }
  return null;
}
