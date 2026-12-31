import type { ServerMessage } from "../shared/protocol.js";
import type { ClientSocket } from "./ws.js";

export const RECONNECT_BASE_MS = 500;
export const RECONNECT_MAX_MS = 8_000;
export const CONNECT_TIMEOUT_MS = 10_000;

export function reconnectDelayMs(
  attempt: number,
  random: () => number = Math.random,
): number {
  const exp = RECONNECT_BASE_MS * 2 ** Math.max(0, attempt);
  const cap = Math.min(RECONNECT_MAX_MS, exp);
  return Math.floor(random() * cap);
}

export function shouldReconnect(halt: string | null): boolean {
  return halt === null;
}

export function terminalStopReason(
  message: ServerMessage,
  autoResume: boolean,
): "replaced" | "ended" | "resume_failed" | null {
  if (message.type === "session_replaced") {
    return "replaced";
  }
  if (message.type === "room_ended") {
    return "ended";
  }
  if (message.type === "error" && message.code === "resume_failed" && autoResume) {
    return "resume_failed";
  }
  return null;
}

export function storedResumeToken(
  code: string,
  load: (code: string) => { token: string } | null,
): string | null {
  if (!code.trim()) {
    return null;
  }
  return load(code)?.token ?? null;
}

export function autoResumeToken(
  activeRoomCode: string | null,
  load: (code: string) => { token: string } | null,
): string | null {
  if (!activeRoomCode) {
    return null;
  }
  return storedResumeToken(activeRoomCode, load);
}

export function createSocketController(options: {
  connect: () => ClientSocket;
  startPingInterval: (socket: ClientSocket, onTimeout?: () => void) => () => void;
  reconnectDelayMs?: (attempt: number) => number;
  shouldReconnect: () => boolean;
  onOpen: (socket: ClientSocket) => void;
  onConnecting?: () => void;
}): { start: () => void; stop: () => void; restart: () => void } {
  const delayMs = options.reconnectDelayMs ?? reconnectDelayMs;
  let stopped = false;
  let attempt = 0;
  let socket: ClientSocket | null = null;
  let stopPing: (() => void) | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;

  function clearTimer(): void {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  }

  function detach(): void {
    if (stopPing) {
      stopPing();
      stopPing = null;
    }
    if (socket) {
      socket.removeEventListener("open", handleOpen);
      socket.removeEventListener("close", handleClose);
      socket.removeEventListener("error", handleClose);
      if (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING) {
        socket.close();
      }
      socket = null;
    }
  }

  function handleOpen(): void {
    if (stopped || !socket) {
      return;
    }
    clearTimer();
    attempt = 0;
    options.onOpen(socket);
  }

  function handleClose(): void {
    if (stopped) {
      return;
    }
    clearTimer();
    if (stopPing) {
      stopPing();
      stopPing = null;
    }
    socket?.removeEventListener("open", handleOpen);
    socket?.removeEventListener("close", handleClose);
    socket?.removeEventListener("error", handleClose);
    socket = null;
    scheduleReconnect();
  }

  function handleStale(): void {
    if (stopped) {
      return;
    }
    scheduleReconnect(true);
  }

  function handleConnectTimeout(): void {
    if (stopped) {
      return;
    }
    detach();
    scheduleReconnect();
  }

  function scheduleReconnect(immediate = false): void {
    if (!options.shouldReconnect()) {
      return;
    }
    options.onConnecting?.();
    if (immediate) {
      open();
      return;
    }
    const delay = delayMs(attempt);
    attempt += 1;
    timer = setTimeout(open, delay);
  }

  function open(): void {
    if (stopped) {
      return;
    }
    clearTimer();
    detach();
    const next = options.connect();
    socket = next;
    stopPing = options.startPingInterval(next, handleStale);
    next.addEventListener("open", handleOpen);
    next.addEventListener("close", handleClose);
    next.addEventListener("error", handleClose);
    timer = setTimeout(() => {
      timer = null;
      handleConnectTimeout();
    }, CONNECT_TIMEOUT_MS);
  }

  return {
    start() {
      if (stopped) {
        return;
      }
      open();
    },
    stop() {
      stopped = true;
      clearTimer();
      detach();
    },
    restart() {
      stopped = false;
      attempt = 0;
      clearTimer();
      open();
    },
  };
}
