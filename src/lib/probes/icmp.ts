import { spawn } from "node:child_process";
import { parseIcmpLatencyMs } from "./classify";
import { classifyProbeError } from "./probe-error";
import type { PingOutcome } from "./tcp";

/**
 * 通过系统 ping 命令做 ICMP 探测。
 * Linux 的 -W 单位是秒（macOS 是毫秒），worker 运行在 Linux 容器内。
 */
export async function icmpPing(host: string, timeoutSec = 3): Promise<PingOutcome> {
  return new Promise((resolve) => {
    const child = spawn("ping", ["-c", "1", "-W", String(timeoutSec), host], {
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    child.stdout?.on("data", (d: Buffer) => {
      stdout += d.toString();
    });
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      resolve({ ok: false, latencyMs: null, error: "timeout", errorKind: "timeout" });
    }, (timeoutSec + 2) * 1000);
    child.on("error", (err) => {
      clearTimeout(timer);
      const error = `ICMP 不可用: ${err.message}`;
      resolve({ ok: false, latencyMs: null, error, errorKind: classifyProbeError(error) });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code === 0) {
        resolve({ ok: true, latencyMs: parseIcmpLatencyMs(stdout) });
      } else {
        resolve({
          ok: false,
          latencyMs: null,
          error: "timeout or unreachable",
          errorKind: "timeout",
        });
      }
    });
  });
}
