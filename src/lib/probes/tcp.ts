import net from "node:net";

export interface PingOutcome {
  ok: boolean;
  latencyMs: number | null;
  error?: string;
}

/** TCP 握手耗时（tcping） */
export function tcpPing(host: string, port: number, timeoutMs = 3000): Promise<PingOutcome> {
  return new Promise((resolve) => {
    const start = Date.now();
    const socket = net.connect({ host, port });
    let settled = false;
    const done = (ok: boolean, error?: string) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve({ ok, latencyMs: ok ? Date.now() - start : null, error });
    };
    socket.setTimeout(timeoutMs);
    socket.on("connect", () => done(true));
    socket.on("timeout", () => done(false, "timeout"));
    socket.on("error", (err) => done(false, err.message));
  });
}
