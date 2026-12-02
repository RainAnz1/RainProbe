"use client";

import { useState, useMemo, useCallback } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Badge, StatusBadge } from "@/components/ui";
import type { TargetStatus, TargetTag } from "@/lib/queries";
import { formatLatency, formatUptime } from "@/lib/format";

const GFW_VERDICT_LABEL: Record<string, string> = {
  ok: "正常",
  server_down: "服务无响应",
  suspected_blocked: "疑似被墙",
  unknown: "未知",
};

const SSL_STATUS_LABELS: Record<string, string> = {
  valid: "证书有效",
  expired: "证书已过期",
  not_yet_valid: "证书尚未生效",
  hostname_mismatch: "域名不匹配",
  self_signed: "自签名证书",
  untrusted_chain: "证书链不可信",
  connection_error: "TLS 连接失败",
  unknown: "证书状态未知",
};

interface TargetRow {
  target: {
    id: number;
    name: string;
    host: string;
    port: number;
    groupName: string;
    checkMethod: string;
    enabled: boolean;
  };
  status: TargetStatus;
  tags: TargetTag[];
  lastLatencyMs: number | null;
  uptime24h: number | null;
  sslDaysLeft: number | null;
  sslStatus: string | null;
  gfwVerdict: string | null;
  hasOpenIncident: boolean;
}

interface TagOption {
  id: number;
  name: string;
  targetCount: number;
}

type StatusFilter = "all" | TargetStatus;

export function TargetTable({
  targets,
  tags,
  probeIntervalMinutes,
}: {
  targets: TargetRow[];
  tags: TagOption[];
  probeIntervalMinutes: number;
}) {
  const router = useRouter();
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [selectedTagIds, setSelectedTagIds] = useState<Set<number>>(new Set());
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [batchLoading, setBatchLoading] = useState(false);
  const [batchTagMode, setBatchTagMode] = useState(false);
  const [batchTagIds, setBatchTagIds] = useState<Set<number>>(new Set());
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [operationError, setOperationError] = useState("");
  const [importResult, setImportResult] = useState<{ created: number; failed: number } | null>(null);

  const filtered = useMemo(() => {
    const q = search.toLowerCase().trim();
    return targets.filter((r) => {
      if (statusFilter !== "all" && r.status !== statusFilter) return false;
      if (selectedTagIds.size > 0) {
        const has = r.tags.some((t) => selectedTagIds.has(t.id));
        if (!has) return false;
      }
      if (q) {
        const haystack = `${r.target.name} ${r.target.host} ${r.tags.map((t) => t.name).join(" ")}`.toLowerCase();
        if (!haystack.includes(q)) return false;
      }
      return true;
    });
  }, [targets, search, statusFilter, selectedTagIds]);

  const allFilteredIds = useMemo(() => new Set(filtered.map((r) => r.target.id)), [filtered]);
  const allSelected = filtered.length > 0 && filtered.every((r) => selected.has(r.target.id));
  const someSelected = selected.size > 0;

  const toggleAll = useCallback(() => {
    if (allSelected) {
      setSelected(new Set());
    } else {
      setSelected(new Set(filtered.map((r) => r.target.id)));
    }
  }, [allSelected, filtered]);

  const toggle = useCallback((id: number) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const toggleTagFilter = useCallback((tagId: number) => {
    setSelectedTagIds((prev) => {
      const next = new Set(prev);
      if (next.has(tagId)) next.delete(tagId);
      else next.add(tagId);
      return next;
    });
    setSelected(new Set());
  }, []);

  const activeIds = useMemo(
    () => [...selected].filter((id) => allFilteredIds.has(id)),
    [selected, allFilteredIds],
  );

  async function batchAction(action: string, extra?: Record<string, unknown>) {
    if (activeIds.length === 0) return;
    setOperationError("");
    setBatchLoading(true);
    try {
      const res = await fetch("/api/targets/batch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, ids: activeIds, ...extra }),
      });
      if (res.ok) {
        setSelected(new Set());
        setBatchTagMode(false);
        setConfirmDelete(false);
        router.refresh();
      } else {
        setOperationError((await res.json()).error || "批量操作失败");
      }
    } catch {
      setOperationError("批量操作请求失败，请重试");
    } finally {
      setBatchLoading(false);
    }
  }

  function toggleBatchTag(id: number) {
    setBatchTagIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function handleExport() {
    const a = document.createElement("a");
    a.href = "/api/targets/export";
    a.download = "";
    a.click();
  }

  function handleImport() {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = ".json";
    input.onchange = async () => {
      const file = input.files?.[0];
      if (!file) return;
      setOperationError("");
      setImportResult(null);
      try {
        const text = await file.text();
        const data = JSON.parse(text);
        const res = await fetch("/api/targets/import", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(data),
        });
        const result = await res.json();
        if (!res.ok) { setOperationError(result.error || "导入失败"); return; }
        setImportResult({ created: result.created ?? 0, failed: result.failed ?? 0 });
        router.refresh();
      } catch (err) {
        setOperationError(err instanceof SyntaxError ? "无法解析 JSON 文件或服务器响应" : "导入请求失败，请重试");
      }
    };
    input.click();
  }

  return (
    <div className="card overflow-hidden !p-0">
      {/* toolbar */}
      <div className="flex flex-wrap items-center gap-2 border-b border-zinc-800 px-4 py-3">
        <h2 className="text-sm font-semibold">监控目标</h2>
        <input
          type="text"
          aria-label="搜索目标"
          className="input ml-2 max-w-xs !py-1.5 text-sm"
          placeholder="搜索名称、主机、标签…"
          value={search}
          onChange={(e) => { setSearch(e.target.value); setSelected(new Set()); }}
        />
        <select
          className="input !w-auto !py-1.5 text-sm"
          aria-label="按状态筛选"
          value={statusFilter}
          onChange={(e) => { setStatusFilter(e.target.value as StatusFilter); setSelected(new Set()); }}
        >
          <option value="all">全部状态</option>
          <option value="up">正常</option>
          <option value="down">宕机</option>
          <option value="degraded">不稳定</option>
          <option value="pending">待检测</option>
        </select>
        <button
          type="button"
          onClick={handleExport}
          className="rounded border border-zinc-700 px-2 py-1 text-xs text-zinc-400 hover:text-zinc-200"
        >
          导出
        </button>
        <button
          type="button"
          onClick={handleImport}
          className="rounded border border-zinc-700 px-2 py-1 text-xs text-zinc-400 hover:text-zinc-200"
        >
          导入
        </button>
        <span className="ml-auto text-xs text-zinc-500">
          <Link href="/system#probe-interval" className="hover:text-zinc-200">每 {probeIntervalMinutes} 分钟探测</Link>
          {" · 页面 60 秒自动刷新"}
        </span>
      </div>

      {operationError && <p role="alert" className="px-4 py-2 text-sm text-red-400">{operationError}</p>}
      {importResult && (
        <div className="flex items-center justify-between border-b border-zinc-800 bg-zinc-900/60 px-4 py-2 text-xs">
          <span className="text-zinc-300">
            导入完成：成功 {importResult.created} 个
            {importResult.failed > 0 && <span className="text-amber-400">，失败 {importResult.failed} 个</span>}
          </span>
          <button
            type="button"
            onClick={() => setImportResult(null)}
            className="text-zinc-500 hover:text-zinc-300"
          >
            关闭
          </button>
        </div>
      )}

      {/* tag filter chips */}
      {tags.length > 0 && (
        <div className="flex flex-wrap gap-1.5 border-b border-zinc-800 px-4 py-2">
          {tags.map((tag) => (
            <button
              key={tag.id}
              type="button"
              onClick={() => toggleTagFilter(tag.id)}
              className={`rounded-md border px-2 py-0.5 text-xs transition-colors ${
                selectedTagIds.has(tag.id)
                  ? "border-emerald-600 bg-emerald-900/40 text-emerald-300"
                  : "border-zinc-700 bg-zinc-800/60 text-zinc-400 hover:text-zinc-200"
              }`}
            >
              {tag.name}
              <span className="ml-1 text-zinc-600">{tag.targetCount}</span>
            </button>
          ))}
          {selectedTagIds.size > 0 && (
            <button
              type="button"
              onClick={() => { setSelectedTagIds(new Set()); setSelected(new Set()); }}
              className="text-xs text-zinc-500 hover:text-zinc-300"
            >
              清除筛选
            </button>
          )}
        </div>
      )}

      {/* batch action bar */}
      {someSelected && (
        <div className="flex flex-wrap items-center gap-2 border-b border-zinc-800 bg-zinc-900/80 px-4 py-2.5">
          <span className="text-xs text-zinc-400">已选 {activeIds.length} 项</span>
          <button
            type="button"
            disabled={batchLoading}
            onClick={() => batchAction("enable")}
            className="rounded border border-zinc-700 px-2 py-0.5 text-xs text-emerald-400 hover:bg-zinc-800"
          >
            启用
          </button>
          <button
            type="button"
            disabled={batchLoading}
            onClick={() => batchAction("disable")}
            className="rounded border border-zinc-700 px-2 py-0.5 text-xs text-amber-400 hover:bg-zinc-800"
          >
            停用
          </button>
          <button
            type="button"
            disabled={batchLoading}
            onClick={() => { setBatchTagMode(!batchTagMode); setBatchTagIds(new Set()); }}
            className="rounded border border-zinc-700 px-2 py-0.5 text-xs text-sky-400 hover:bg-zinc-800"
          >
            设置标签
          </button>
          {!confirmDelete ? (
            <button
              type="button"
              disabled={batchLoading}
              onClick={() => setConfirmDelete(true)}
              className="rounded border border-red-800/60 px-2 py-0.5 text-xs text-red-400 hover:bg-red-900/30"
            >
              删除
            </button>
          ) : (
            <span className="flex items-center gap-1">
              <span className="text-xs text-red-400">确认删除 {activeIds.length} 个目标？</span>
              <button
                type="button"
                disabled={batchLoading}
                onClick={() => batchAction("delete")}
                className="rounded border border-red-700 bg-red-900/40 px-2 py-0.5 text-xs text-red-300"
              >
                确认
              </button>
              <button
                type="button"
                onClick={() => setConfirmDelete(false)}
                className="rounded border border-zinc-700 px-2 py-0.5 text-xs text-zinc-400"
              >
                取消
              </button>
            </span>
          )}
          <button
            type="button"
            onClick={() => { setSelected(new Set()); setConfirmDelete(false); setBatchTagMode(false); }}
            className="ml-auto text-xs text-zinc-500 hover:text-zinc-300"
          >
            取消选择
          </button>
        </div>
      )}

      {/* batch tag picker */}
      {someSelected && batchTagMode && (
        <div className="flex flex-wrap items-center gap-2 border-b border-zinc-800 bg-zinc-950/60 px-4 py-2">
          <span className="text-xs text-zinc-500">选择标签：</span>
          {tags.map((tag) => (
            <button
              key={tag.id}
              type="button"
              onClick={() => toggleBatchTag(tag.id)}
              className={`rounded-md border px-2 py-0.5 text-xs transition-colors ${
                batchTagIds.has(tag.id)
                  ? "border-sky-600 bg-sky-900/40 text-sky-300"
                  : "border-zinc-700 bg-zinc-800/60 text-zinc-400 hover:text-zinc-200"
              }`}
            >
              {tag.name}
            </button>
          ))}
          <button
            type="button"
            disabled={batchLoading}
            onClick={() => batchAction("setTags", { tagIds: [...batchTagIds] })}
            className="rounded border border-sky-700 bg-sky-900/30 px-2 py-0.5 text-xs text-sky-300 hover:bg-sky-900/50"
          >
            应用
          </button>
        </div>
      )}

      {/* table */}
      {filtered.length === 0 ? (
        <div className="px-5 py-16 text-center text-sm text-zinc-500">
          {targets.length === 0
            ? "还没有监控目标，点击右上角「添加监控」开始。"
            : "没有匹配的监控目标。"}
        </div>
      ) : (
        <>
          <ul className="divide-y divide-zinc-800 sm:hidden">{filtered.map((r) => (
            <li key={r.target.id} className="flex items-center gap-3 px-4 py-3">
              <input type="checkbox" aria-label={`选择 ${r.target.name}`} checked={selected.has(r.target.id)} onChange={() => toggle(r.target.id)} />
              <Link href={`/targets/${r.target.id}`} className="min-w-0 flex-1"><strong className="break-all">{r.target.name}</strong><span className="mt-1 block text-xs text-zinc-400">{formatLatency(r.lastLatencyMs)} · 24h 可用率 {formatUptime(r.uptime24h)}</span></Link>
              {r.target.enabled ? <StatusBadge status={r.status} /> : <Badge>已停用</Badge>}
            </li>
          ))}</ul>
          <div className="hidden overflow-x-auto sm:block">
          <table className="w-full min-w-[800px]">
            <thead className="border-b border-zinc-800">
              <tr>
                <th className="table-th w-10">
                  <input
                    type="checkbox"
                    aria-label="选择全部筛选结果"
                    checked={allSelected}
                    onChange={toggleAll}
                    className="size-3.5 accent-emerald-500"
                  />
                </th>
                <th className="table-th">状态</th>
                <th className="table-th">目标</th>
                <th className="table-th">标签</th>
                <th className="table-th">检测方式</th>
                <th className="table-th">延迟</th>
                <th className="table-th">24h 可用率</th>
                <th className="table-th">证书</th>
                <th className="table-th">被墙检测</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((r) => (
                <tr
                  key={r.target.id}
                  className={`border-b border-zinc-800/60 last:border-0 hover:bg-zinc-800/30 ${
                    selected.has(r.target.id) ? "bg-zinc-800/20" : ""
                  }`}
                >
                  <td className="table-td">
                    <input
                      type="checkbox"
                      aria-label={`选择 ${r.target.name}`}
                      checked={selected.has(r.target.id)}
                      onChange={() => toggle(r.target.id)}
                      className="size-3.5 accent-emerald-500"
                    />
                  </td>
                  <td className="table-td">
                    <span className="flex flex-wrap items-center gap-1.5">
                      <StatusBadge status={r.status} />
                      {!r.target.enabled ? <Badge tone="zinc">已停用</Badge> : null}
                    </span>
                  </td>
                  <td className="table-td">
                    <Link
                      href={`/targets/${r.target.id}`}
                      className="font-medium text-zinc-100 hover:text-emerald-400"
                    >
                      {r.target.name}
                    </Link>
                    <div className="font-mono text-xs text-zinc-500">
                      {r.target.host}:{r.target.port}
                    </div>
                  </td>
                  <td className="table-td">
                    {r.tags.length > 0 ? (
                      <span className="flex flex-wrap gap-1">
                        {r.tags.map((t) => (
                          <Badge key={t.id} tone="zinc">{t.name}</Badge>
                        ))}
                      </span>
                    ) : (
                      <span className="text-zinc-600">—</span>
                    )}
                  </td>
                  <td className="table-td">
                    <Badge tone="zinc">{r.target.checkMethod.toUpperCase()}</Badge>
                  </td>
                  <td className="table-td font-mono">{formatLatency(r.lastLatencyMs)}</td>
                  <td className="table-td font-mono">{formatUptime(r.uptime24h)}</td>
                  <td className="table-td">
                    {r.sslStatus && r.sslStatus !== "valid" ? (
                      <Badge tone="red">
                        {SSL_STATUS_LABELS[r.sslStatus] ?? r.sslStatus}
                      </Badge>
                    ) : r.sslDaysLeft === null ? (
                      <span className="text-zinc-600">&mdash;</span>
                    ) : (
                      <span
                        className={`font-mono ${
                          r.sslDaysLeft <= 7
                            ? "text-red-400"
                            : r.sslDaysLeft <= 30
                              ? "text-amber-400"
                              : "text-zinc-300"
                        }`}
                      >
                        {r.sslDaysLeft} 天
                      </span>
                    )}
                  </td>
                  <td className="table-td">
                    {r.gfwVerdict === null ? (
                      <span className="text-zinc-600">&mdash;</span>
                    ) : (
                      <Badge
                        tone={
                          r.gfwVerdict === "ok"
                            ? "emerald"
                            : r.gfwVerdict === "suspected_blocked"
                              ? "red"
                              : "zinc"
                        }
                      >
                        {GFW_VERDICT_LABEL[r.gfwVerdict as string] ?? r.gfwVerdict}
                      </Badge>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div></>
      )}
    </div>
  );
}
