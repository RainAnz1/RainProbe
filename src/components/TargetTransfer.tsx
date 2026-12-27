"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { failedTargetsJson, readTargetFile, targetImportReport, type ImportReport } from "@/lib/target-import-report";

function downloadJson(text: string, filename: string) {
  const file = new Blob([text], { type: "application/json;charset=utf-8" });
  const link = document.createElement("a");
  link.href = URL.createObjectURL(file);
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

export function TargetExport({ ids, label, count, disabled }: {
  ids?: number[]; label: string; count: number; disabled: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function handleExport() {
    if (busy || !count || disabled) return;
    if (ids && ids.length > 500) return setError("单次最多导出 500 个指定目标，请缩小选择范围。");
    setBusy(true);
    setError("");
    try {
      const response = await fetch(`/api/targets/export${ids ? `?ids=${ids.join(",")}` : ""}`, {
        cache: "no-store", redirect: "error",
      });
      if (response.status === 401) return setError("导出需要管理员权限，请先登录。");
      if (response.status === 409) return setError("部分目标已不存在，请刷新后重新选择。");
      if (!response.ok || !response.headers.get("content-type")?.includes("application/json")) throw new Error();
      const text = await response.text();
      const data = JSON.parse(text);
      if (data?.version !== 1 || !Array.isArray(data.targets)) throw new Error();
      if (data.targets.length !== count) return setError("导出数量与页面不符，请刷新后重试。");
      downloadJson(text, `targets-export-${new Date().toISOString().slice(0, 10)}.json`);
    } catch {
      setError("导出失败，请检查连接后重试。");
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <button
        type="button"
        disabled={busy || !count || disabled}
        onClick={handleExport}
        className="rounded border border-zinc-700 px-2 py-1 text-xs text-zinc-400 hover:text-zinc-200 disabled:opacity-50"
      >
        {busy ? "导出中…" : `${label}（${count}）`}
      </button>
      {error && (
        <div role="alert" className="order-last flex basis-full items-center gap-2 text-sm text-red-400">
          {error}
          <button type="button" className="text-xs text-zinc-300 hover:underline" onClick={() => setError("")}>关闭</button>
        </div>
      )}
    </>
  );
}

export function TargetImport() {
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const inFlight = useRef(false);
  const [busy, setBusy] = useState(false);
  const [report, setReport] = useState<ImportReport | null>(null);
  const [issue, setIssue] = useState<{ message: string; uncertain?: boolean } | null>(null);

  async function importFile(file: File) {
    if (inFlight.current || issue?.uncertain) return;
    inFlight.current = true;
    setBusy(true);
    setIssue(null);
    let submitted = false;
    try {
      const data = readTargetFile(await file.text());
      if ("error" in data) return setIssue({ message: data.error });
      if (!window.confirm(`确定导入 ${data.targets.length} 个监控目标？导入只会新增目标，重复提交会创建重复项。`)) return;
      const body = JSON.stringify({ version: 1, targets: data.targets });
      setReport(null);
      submitted = true;
      const response = await fetch("/api/targets/import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body,
        redirect: "error",
      });
      if (response.status === 401) return setIssue({ message: "导入需要管理员权限，请先登录。" });
      if (response.status === 400) return setIssue({ message: "文件格式不符合导入要求，请核对导出格式。" });
      const result = response.ok ? targetImportReport(data.targets, await response.json()) : null;
      if (!result) throw new Error();
      setReport(result);
      if (result.created) router.refresh();
    } catch {
      if (!submitted) return setIssue({ message: "文件读取失败，尚未提交导入。" });
      setIssue({
        message: "未能确认导入结果，部分目标可能已创建。请先核对目标列表，避免重复导入。",
        uncertain: true,
      });
      router.refresh();
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  return (
    <>
      <input type="file" hidden ref={input} accept=".json,application/json" onChange={(event) => {
        const file = event.currentTarget.files?.[0];
        event.currentTarget.value = "";
        if (file) void importFile(file);
      }} />
      <button
        type="button"
        onClick={() => input.current?.click()}
        disabled={busy || issue?.uncertain}
        className="rounded border border-zinc-700 px-2 py-1 text-xs text-zinc-400 hover:text-zinc-200 disabled:opacity-50"
      >
        {busy ? "导入中…" : "导入"}
      </button>
      {issue && (
        <div role="alert" className="order-last flex basis-full flex-wrap items-center gap-2 text-sm text-red-400">
          {issue.message}
          <button type="button" className="text-xs text-zinc-300 hover:underline" onClick={() => setIssue(null)}>
            {issue.uncertain ? "已核对目标" : "关闭"}
          </button>
        </div>
      )}
      {report && (
        <div className="order-last min-w-0 basis-full space-y-2 border-t border-zinc-800 pt-3 text-sm">
          <div className="flex flex-wrap items-center gap-2">
            <p role="status">
              上次导入新增 {report.created} 个目标
              {report.failures.length > 0 && <span className="text-amber-400">，{report.failures.length} 个未导入</span>}
            </p>
            {report.failures.length > 0 && (
              <button type="button" className="text-sky-400 hover:underline"
                onClick={() => downloadJson(failedTargetsJson(report), "rainprobe-failed-targets.json")}>
                下载失败项 JSON
              </button>
            )}
            <button type="button" className="ml-auto text-xs text-zinc-400 hover:underline" onClick={() => setReport(null)}>
              关闭
            </button>
          </div>
          {report.failures.length > 0 && (
            <>
              <p className="text-xs text-zinc-400">序号对应原文件。下载的文件仅含失败项的原始配置，修正后只导入这份文件。</p>
              <ul aria-label="导入失败项" tabIndex={0} className="max-h-52 divide-y divide-zinc-800 overflow-y-auto text-xs">
                {report.failures.map(({ index, name, error }) => (
                  <li key={index} className="flex flex-wrap gap-x-3 gap-y-1 py-2">
                    <span className="text-zinc-400">第 {index + 1} 项</span>
                    <bdi className="break-all font-medium">{name}</bdi>
                    <span className="break-words text-amber-400">{error}</span>
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      )}
    </>
  );
}
