import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { getDataDir } from "@/lib/db/paths";

interface FeishuCredentials {
  url: string;
  secret: string;
}

interface FeishuConfiguration {
  source: "panel" | "environment" | "none";
  credentials: FeishuCredentials | null;
}

const FEISHU_WEBHOOK = /^https:\/\/open\.feishu\.cn\/open-apis\/bot\/v2\/hook\/[a-zA-Z0-9_-]{1,128}$/;

function settingsPath(): string {
  return path.join(getDataDir(), "feishu-settings.json");
}

export function parseFeishuSettings(input: unknown): FeishuCredentials | null {
  if (!input || typeof input !== "object" || !("url" in input) || typeof input.url !== "string") {
    return null;
  }
  const url = input.url.trim();
  const secret = "secret" in input ? input.secret : "";
  if (!FEISHU_WEBHOOK.test(url) || typeof secret !== "string" || secret.length > 256 || /\s/.test(secret.trim())) {
    return null;
  }
  return { url, secret: secret.trim() };
}

export function readFeishuConfiguration(): FeishuConfiguration {
  try {
    const saved: unknown = JSON.parse(readFileSync(settingsPath(), "utf8"));
    return { source: "panel", credentials: parseFeishuSettings(saved) };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      return { source: "panel", credentials: null };
    }
  }

  const url = process.env.ALERT_FEISHU_WEBHOOK_URL;
  if (!url?.trim()) return { source: "none", credentials: null };
  const protocol = URL.canParse(url) ? new URL(url).protocol : null;
  return {
    source: "environment",
    credentials: protocol === "http:" || protocol === "https:"
      ? { url, secret: process.env.ALERT_FEISHU_SECRET ?? "" }
      : null,
  };
}

export function feishuSettingsStatus(config = readFeishuConfiguration()) {
  return {
    source: config.source,
    configured: config.source !== "none",
    ready: config.credentials !== null,
    signed: Boolean(config.credentials?.secret.trim()),
    detail: config.credentials
      ? "Webhook 地址已配置"
      : { none: "未配置", panel: "面板设置无法读取，请重新保存", environment: "环境变量中的地址格式无效" }[config.source],
  };
}

export async function saveFeishuSettings(settings: FeishuCredentials): Promise<void> {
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

export async function clearFeishuSettings(): Promise<void> {
  await rm(settingsPath(), { force: true });
}
