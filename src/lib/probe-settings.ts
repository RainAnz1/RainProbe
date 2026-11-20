import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { getDataDir } from "@/lib/db/paths";

export const DEFAULT_PROBE_INTERVAL_MINUTES = 5;
export const MIN_PROBE_INTERVAL_MINUTES = 1;
export const MAX_PROBE_INTERVAL_MINUTES = 1440;

interface ProbeSettings {
  intervalMinutes: number;
}

function settingsPath(): string {
  return path.join(getDataDir(), "probe-settings.json");
}

export function parseProbeSettings(input: unknown): ProbeSettings | null {
  if (!input || typeof input !== "object" || !("intervalMinutes" in input)) return null;
  const { intervalMinutes } = input;
  if (typeof intervalMinutes !== "number" || !Number.isInteger(intervalMinutes)
      || intervalMinutes < MIN_PROBE_INTERVAL_MINUTES || intervalMinutes > MAX_PROBE_INTERVAL_MINUTES) {
    return null;
  }
  return { intervalMinutes };
}

export function readProbeSettings(): ProbeSettings {
  try {
    const saved: unknown = JSON.parse(readFileSync(settingsPath(), "utf8"));
    return parseProbeSettings(saved) ?? { intervalMinutes: DEFAULT_PROBE_INTERVAL_MINUTES };
  } catch {
    return { intervalMinutes: DEFAULT_PROBE_INTERVAL_MINUTES };
  }
}

export async function saveProbeSettings(settings: ProbeSettings): Promise<void> {
  const file = settingsPath();
  const pending = `${file}.${randomUUID()}.tmp`;
  await mkdir(path.dirname(file), { recursive: true });
  try {
    await writeFile(pending, JSON.stringify(settings), { flag: "wx", mode: 0o600, flush: true });
    await rename(pending, file);
  } finally {
    await rm(pending, { force: true });
  }
}
