"use client";

import { useCallback, useEffect, useState } from "react";

interface BackupInfo {
  name: string;
  sizeBytes: number;
  createdAt: number;
}

interface Verification {
  ok: boolean;
  integrity: string[];
  foreignKeyViolations: number;
  schemaVersion: number;
  counts: { targets: number; probe_results: number; incidents: number } | null;
  error: string | null;
}

function sizeText(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MiB`;
}

async function errorFromResponse(response: Response): Promise<string> {
  const data = (await response.json().catch(() => null)) as { error?: string } | null;
  return response.status === 401
    ? "需要管理授权，请先前往管理登录页面。"
    : (data?.error ?? `请求失败（HTTP ${response.status}）`);
}

async function fetchBackups(): Promise<BackupInfo[]> {
  const response = await fetch("/api/admin/backups", { cache: "no-store" });
  if (!response.ok) throw new Error(await errorFromResponse(response));
  const data = (await response.json()) as { backups: BackupInfo[] };
  return data.backups;
}

export function BackupManager() {
  const [backups, setBackups] = useState<BackupInfo[]>([]);
  const [verification, setVerification] = useState<Record<string, Verification>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setBackups(await fetchBackups());
  }, []);

  useEffect(() => {
    let active = true;
    fetchBackups().then(
      (items) => {
        if (active) setBackups(items);
      },
      (reason) => {
        if (active) setError(reason instanceof Error ? reason.message : String(reason));
      },
    );
    return () => {
      active = false;
    };
  }, []);

  async function createBackup() {
    setBusy("create");
    setError(null);
    try {
      const response = await fetch("/api/admin/backups", { method: "POST" });
      if (!response.ok) throw new Error(await errorFromResponse(response));
      await refresh();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(null);
    }
  }

  async function verify(name: string) {
    setBusy(`verify:${name}`);
    setError(null);
    try {
      const response = await fetch(`/api/admin/backups/${encodeURIComponent(name)}/verify`, {
        method: "POST",
      });
      const data = (await response.json()) as { verification?: Verification; error?: string };
      if (!response.ok && !data.verification) throw new Error(data.error ?? "校验失败");
      const result = data.verification;
      if (result) setVerification((current) => ({ ...current, [name]: result }));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(null);
    }
  }

  async function download(name: string) {
    setBusy(`download:${name}`);
    setError(null);
    try {
      const response = await fetch(`/api/admin/backups/${encodeURIComponent(name)}`);
      if (!response.ok) throw new Error(await errorFromResponse(response));
      const url = URL.createObjectURL(await response.blob());
      const link = document.createElement("a");
      link.href = url;
      link.download = name;
      link.click();
      URL.revokeObjectURL(url);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-zinc-400">备份使用 SQLite 在线快照，创建后会立即执行完整性校验。</p>
        <button className="btn btn-primary" disabled={busy !== null} onClick={createBackup}>
          {busy === "create" ? "创建中…" : "立即创建备份"}
        </button>
      </div>
      {error ? <p className="rounded border border-red-900 bg-red-950/40 p-3 text-sm text-red-300">{error}</p> : null}
      <div className="overflow-x-auto rounded-lg border border-zinc-800">
        <table className="w-full text-sm">
          <thead className="bg-zinc-900/80 text-left text-xs text-zinc-500">
            <tr>
              <th className="px-3 py-2">文件</th>
              <th className="px-3 py-2">创建时间</th>
              <th className="px-3 py-2">大小</th>
              <th className="px-3 py-2">校验</th>
              <th className="px-3 py-2 text-right">操作</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-zinc-800">
            {backups.map((backup) => {
              const checked = verification[backup.name];
              return (
                <tr key={backup.name}>
                  <td className="px-3 py-2 font-mono text-xs text-zinc-300">{backup.name}</td>
                  <td className="px-3 py-2 text-zinc-400">
                    {new Date(backup.createdAt * 1000).toLocaleString("zh-CN")}
                  </td>
                  <td className="px-3 py-2 font-mono text-zinc-400">{sizeText(backup.sizeBytes)}</td>
                  <td className="px-3 py-2 text-xs">
                    {!checked ? (
                      <span className="text-zinc-500">未手动校验</span>
                    ) : checked.ok ? (
                      <span className="text-emerald-400">
                        通过 · v{checked.schemaVersion} · 目标 {checked.counts?.targets ?? 0}
                      </span>
                    ) : (
                      <span className="text-red-400">失败：{checked.error}</span>
                    )}
                  </td>
                  <td className="px-3 py-2 text-right">
                    <div className="flex justify-end gap-2">
                      <button
                        className="btn"
                        disabled={busy !== null}
                        onClick={() => verify(backup.name)}
                      >
                        {busy === `verify:${backup.name}` ? "校验中…" : "校验"}
                      </button>
                      <button
                        className="btn"
                        disabled={busy !== null}
                        onClick={() => download(backup.name)}
                      >
                        {busy === `download:${backup.name}` ? "下载中…" : "下载"}
                      </button>
                    </div>
                  </td>
                </tr>
              );
            })}
            {backups.length === 0 ? (
              <tr>
                <td colSpan={5} className="px-3 py-8 text-center text-zinc-500">
                  暂无备份
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>
    </div>
  );
}
