import { MAX_NICKNAME_LENGTH } from "./constants.js";

export type ParsedNickname = {
  display: string;
  key: string;
};

export function parseNickname(raw: string): ParsedNickname | null {
  const display = raw.trim();
  if (display.length === 0 || display.length > MAX_NICKNAME_LENGTH) {
    return null;
  }
  return {
    display,
    key: display.normalize("NFKC").toLocaleLowerCase("en"),
  };
}

export function normalizeRoomCode(raw: string): string {
  return raw.trim().toUpperCase();
}

export function normalizeAnswer(raw: string): string {
  return raw
    .normalize("NFC")
    .toLocaleLowerCase("en")
    .replace(/[^\p{L}\p{N}\s]+/gu, "")
    .replace(/\s+/g, " ")
    .trim();
}
