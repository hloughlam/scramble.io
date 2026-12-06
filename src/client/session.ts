type StoredSession = {
  token: string;
  playerId: string;
  code: string;
};

const keyFor = (code: string) => `scramble.session.${code.toUpperCase()}`;

export function saveSession(session: StoredSession): void {
  localStorage.setItem(keyFor(session.code), JSON.stringify(session));
}

export function loadSession(code: string): StoredSession | null {
  const raw = localStorage.getItem(keyFor(code));
  if (!raw) {
    return null;
  }
  try {
    const value = JSON.parse(raw) as StoredSession;
    if (
      typeof value.token === "string" &&
      typeof value.playerId === "string" &&
      typeof value.code === "string"
    ) {
      return value;
    }
    return null;
  } catch {
    return null;
  }
}

export function clearSession(code: string): void {
  localStorage.removeItem(keyFor(code));
}
