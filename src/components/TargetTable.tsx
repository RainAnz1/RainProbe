"use client";

import { useState, useMemo, useCallback } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Badge, StatusBadge } from "@/components/ui";
import { TargetExport, TargetImport } from "@/components/TargetTransfer";
import type { TargetWithStatus } from "@/lib/queries";
import { formatDateTime, formatLatency, formatRelative, formatUptime } from "@/lib/format";
import { GFW_VERDICT_LABEL, type GfwVerdict } from "@/lib/probes/classify";
import { httpStatusLabel } from "@/lib/probes/probe-error";
import { formatProbeAddress } from "@/lib/target-address";
import { targetFilter, type StatusFilter } from "@/lib/target-filter";
import { certificateAttentionLabel, SSL_STATUS_LABELS } from "@/lib/ssl-status";

interface TagOption {
  id: number;
  name: string;
  targetCount: number;
}

type QualityOrder = "default" | "firstTry" | "uptime" | "latency";

function LastProbe({ row, now }: { row: TargetWithStatus; now: number }) {
  if (!row.target.enabled || !row.lastProbeTs) return null;
  return (
    <span className="block text-xs text-zinc-400" title={formatDateTime(row.lastProbeTs, { seconds: true })}>
      {row.monitoringStatus === "down" && row.lastHttpStatus != null && (
        <span className="block font-medium text-red-300">{httpStatusLabel(row.lastHttpStatus)}</span>
      )}
      上次探测 {formatRelative(row.lastProbeTs, now)}
    </span>
  );
}

function currentLatency(row: TargetWithStatus) {
  return row.monitoringStatus === "stale" || !row.target.enabled ? "—" : formatLatency(row.lastLatencyMs);
}

function MobileStatus({ row }: { row: TargetWithStatus }) {
  const certificate = certificateAttentionLabel(row);
  const blocked = row.target.enabled && row.gfwVerdict === "suspected_blocked";
  if (!certificate && !blocked) return <StatusBadge status={row.monitoringStatus} />;
  return (
    <div className="flex shrink-0 flex-col items-end gap-1 text-xs">
      <span className="flex items-center gap-1 text-zinc-400">
        {row.target.checkMethod === "icmp" ? "ICMP 探测" : "业务连接"} <StatusBadge status={row.monitoringStatus} />
      </span>
      {certificate && (
        <Link href={`/targets/${row.target.id}#certificate`} className="py-1 text-amber-400">
          <span className="sr-only">查看证书详情，</span>{certificate} ↗
        </Link>
      )}
      {blocked && (
        <Link href={`/targets/${row.target.id}#reachability`} className="py-1 text-amber-400">
          辅助检查异常 ↗
        </Link>
      )}
    </div>
  );
}

function CertificateCell({ row }: { row: TargetWithStatus }) {
  const { target, sslStatus, sslDaysLeft } = row;
  if (!target.enabled || !target.sslMonitor) return <span className="text-zinc-500">—</span>;
  const issue = sslStatus && sslStatus !== "valid" ? SSL_STATUS_LABELS[sslStatus] ?? sslStatus : null;
  if (!issue && sslDaysLeft === null) return <span className="text-zinc-600">—</span>;
  const color = sslDaysLeft !== null && sslDaysLeft <= 7 ? "text-red-400"
    : sslDaysLeft !== null && sslDaysLeft <= 30 ? "text-amber-400" : "text-zinc-300";
  return (
    <Link href={`/targets/${target.id}#certificate`} title="查看证书详情" className="hover:underline">
      <span className="sr-only">{target.name} 的证书详情，</span>
      {issue ? <Badge tone="red">{issue}</Badge> : <span className={`font-mono ${color}`}>{sslDaysLeft} 天</span>}
    </Link>
  );
}

function Quality24h({ row, order }: { row: TargetWithStatus; order: QualityOrder }) {
  const { total, failed, retried, firstTryPct, avgLatencyMs } = row.quality24h;
  return (
    <>
      <span className="inline-block font-mono">{formatUptime(row.uptime24h)}</span>
      {order !== "default" && (
        <span className="flex flex-wrap gap-x-2 text-xs text-zinc-400">
          {order === "firstTry" && <span>首试成功率 {formatUptime(firstTryPct)}</span>}
          {order === "latency" && <span>平均延迟 {formatLatency(avgLatencyMs)}</span>}
          <span>探测 {total} 次</span>
        </span>
      )}
      {(failed > 0 || retried > 0) && (
        <span className="flex flex-wrap gap-x-2 text-xs text-amber-400">
          {failed > 0 && <span>失败 {failed} 次</span>}
          {retried > 0 && <span>重试后成功 {retried} 次</span>}
        </span>
      )}
    </>
  );
}

export function TargetTable({
  targets,
  tags,
  probeIntervalMinutes,
  now,
}: {
  targets: TargetWithStatus[];
  tags: TagOption[];
  probeIntervalMinutes: number;
  now: number;
}) {
  const router = useRouter();
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [qualityOrder, setQualityOrder] = useState<QualityOrder>("default");
  const [selectedTagIds, setSelectedTagIds] = useState<Set<number>>(new Set());
  const [selected, setSelected] = useState<Map<number, number>>(new Map());
  const [batchLoading, setBatchLoading] = useState(false);
  const [batchTagMode, setBatchTagMode] = useState(false);
  const [batchTags, setBatchTags] = useState<Map<number, string>>(new Map());
  const [operationError, setOperationError] = useState("");

  const filtered = useMemo(() => {
    const rows = targets.filter(targetFilter(search, statusFilter, selectedTagIds));
    if (qualityOrder === "default") return rows;
    const metric = (row: TargetWithStatus) => qualityOrder === "firstTry"
      ? row.quality24h.firstTryPct
      : qualityOrder === "latency" ? row.quality24h.avgLatencyMs : row.uptime24h;
    return rows.sort((a, b) => {
      const left = metric(a);
      const right = metric(b);
      if (left === null) return right === null ? 0 : 1;
      if (right === null) return -1;
      return qualityOrder === "latency" ? right - left : left - right;
    });
  }, [targets, search, statusFilter, selectedTagIds, qualityOrder]);

  const activeTargets = useMemo(() => filtered.filter((r) => selected.has(r.target.id)), [filtered, selected]);
  const activeIds = activeTargets.map((r) => r.target.id);
  const toEnable = activeTargets.filter(({ target }) => !target.enabled);
  const toDisable = activeTargets.filter(({ target }) => target.enabled);
  const someSelected = activeIds.length > 0;
  const hasSelection = selected.size > 0;
  const staleSelection = activeIds.length !== selected.size ||
    activeTargets.some(({ target }) => selected.get(target.id) !== target.settingsRevision);
  const allSelected = someSelected && activeIds.length === filtered.length;
  const staleTags = [...batchTags].some(([id, name]) => !tags.some((tag) => tag.id === id && tag.name === name));
  const hasFilter = Boolean(search.trim() || selectedTagIds.size || statusFilter !== "all");

  const clearSelection = useCallback(() => {
    setSelected(new Map());
    setBatchTagMode(false);
    setOperationError("");
  }, []);

  const toggleAll = useCallback(() => {
    if (allSelected) {
      clearSelection();
    } else {
      setSelected(new Map(filtered.map(({ target }) => [target.id, target.settingsRevision])));
    }
  }, [allSelected, filtered, clearSelection]);

  const toggle = useCallback(({ id, settingsRevision }: TargetWithStatus["target"]) => {
    setSelected((prev) => {
      const next = new Map(prev);
      if (next.has(id)) next.delete(id);
      else next.set(id, settingsRevision);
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
    clearSelection();
  }, [clearSelection]);

  function clearFilters() {
    setSearch("");
    setStatusFilter("all");
    setSelectedTagIds(new Set());
    clearSelection();
  }

  async function batchAction(action: "enable" | "disable" | "delete" | "setTags") {
    const affected = action === "disable" ? toDisable : action === "enable" ? toEnable : activeTargets;
    if (batchLoading || staleSelection || !affected.length || (action === "setTags" && staleTags)) return;
    setOperationError("");
    const ids = affected.map(({ target }) => target.id);
    const tagIds = action === "setTags" ? [...batchTags.keys()] : undefined;
    const expectedTagNames = action === "setTags" ? [...batchTags.values()] : undefined;
    if (ids.length > 200) return setOperationError("每次最多操作 200 个目标，请减少选择。");
    if (tagIds && tagIds.length > 20) return setOperationError("每个目标最多设置 20 个标签。");

    if (action !== "enable") {
      // 确认和提交使用同一次点击的目标列表，不保留可被其他选择复用的确认状态。
      const names = affected.slice(0, 3).map(({ target }) =>
        `「${target.name}」${formatProbeAddress(target)}`
      ).join("\n");
      const scope = `所选的 ${ids.length} 个目标`;
      let prompt: string;
      if (action === "disable") {
        prompt = `确定停用这 ${ids.length} 个已启用的目标？停用期间将暂停探测，已公开的目标会从公开页隐藏。未恢复的事件将结束，不发送恢复通知。`;
      } else if (action === "delete") {
        prompt = `确定删除${scope}？相关探测记录、证书历史和事件将一并删除，无法撤销。`;
      } else {
        prompt = expectedTagNames?.length
          ? `确定用标签「${expectedTagNames.join("、")}」覆盖${scope}的全部原有标签？`
          : `确定清空${scope}的全部标签？`;
      }
      if (!window.confirm(`${prompt}\n\n${names}${ids.length > 3 ? "\n…" : ""}`)) return;
    }

    setBatchLoading(true);
    try {
      const res = await fetch("/api/targets/batch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action, ids, tagIds, expectedTagNames,
          settingsRevisions: ids.map((id) => selected.get(id)),
        }),
      });
      if (res.ok) {
        clearSelection();
        router.refresh();
      } else {
        if (res.status === 409 || res.status === 404) {
          clearSelection();
          router.refresh();
        }
        setOperationError((await res.json()).error || "批量操作失败");
      }
    } catch {
      setOperationError("未能确认批量操作结果，请先核对目标列表。");
      router.refresh();
    } finally {
      setBatchLoading(false);
    }
  }

  function toggleBatchTag({ id, name }: TagOption) {
    setBatchTags((prev) => {
      const next = new Map(prev);
      if (next.get(id) === name) next.delete(id);
      else next.set(id, name);
      return next;
    });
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
          placeholder="搜索名称、主机:端口、Host、标签…"
          value={search}
          onChange={(e) => { setSearch(e.target.value); clearSelection(); }}
        />
        <select
          className="input !w-auto !py-1.5 text-sm"
          aria-label="按状态筛选"
          value={statusFilter}
          onChange={(e) => { setStatusFilter(e.target.value as StatusFilter); clearSelection(); }}
        >
          <option value="all">全部状态</option>
          <option value="up">正常</option>
          <option value="down">不可用</option>
          <option value="4xx">HTTP 4xx</option>
          <option value="5xx">HTTP 5xx</option>
          <option value="degraded">不稳定</option>
          <option value="recovering">恢复确认中</option>
          <option value="stale">数据过期</option>
          <option value="pending">待检测</option>
          <option value="disabled">已停用</option>
          <option value="certificate">证书需关注</option>
        </select>
        <select
          className="input !w-auto max-w-full !py-1.5 text-sm"
          aria-label="按近 24 小时质量排序"
          value={qualityOrder}
          onChange={(e) => setQualityOrder(e.target.value as QualityOrder)}
        >
          <option value="default">默认顺序</option>
          <option value="firstTry">24h 首试成功率从低到高</option>
          <option value="uptime">24h 可用率从低到高</option>
          <option value="latency">24h 平均延迟从高到低</option>
        </select>
        <TargetExport
          label={hasSelection ? "导出已选" : hasFilter ? "导出筛选结果" : "导出全部"}
          ids={hasSelection ? activeIds : hasFilter ? filtered.map((row) => row.target.id) : undefined}
          count={hasSelection ? selected.size : filtered.length}
          disabled={staleSelection}
        />
        <TargetImport />
        {hasFilter && (
          <button type="button" onClick={clearFilters} className="text-xs text-zinc-400 hover:text-zinc-200">
            清除筛选
          </button>
        )}
        <span className="ml-auto text-xs text-zinc-500">
          <Link href="/system#probe-interval" className="hover:text-zinc-200">每 {probeIntervalMinutes} 分钟探测</Link>
          {" · 页面 60 秒自动刷新"}
        </span>
        {qualityOrder !== "default" && (
          <p className="basis-full text-xs text-zinc-400">
            近 24 小时按目标统计，包含此前配置的记录。
            {qualityOrder === "firstTry" && "首试成功率为无需重试即成功的探测占比。"}
            {qualityOrder === "uptime" && "重试后成功也计入可用率。"}
            {qualityOrder === "latency" && "平均延迟只统计成功且有耗时的探测。"}
          </p>
        )}
      </div>

      {operationError && <p role="alert" className="px-4 py-2 text-sm text-red-400">{operationError}</p>}
      {staleSelection && (
        <p role="status" className="px-4 py-2 text-sm text-amber-400">
          所选目标有变更或已离开当前列表，请核对后重新选择。
          <button type="button" className="ml-2 underline" onClick={clearSelection}>取消选择</button>
        </p>
      )}

      {/* tag filter chips */}
      {tags.length > 0 && (
        <div className="flex flex-wrap gap-1.5 border-b border-zinc-800 px-4 py-2">
          {tags.map((tag) => (
            <button
              key={tag.id}
              type="button"
              onClick={() => toggleTagFilter(tag.id)}
              aria-pressed={selectedTagIds.has(tag.id)}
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
        </div>
      )}

      {/* batch action bar */}
      {someSelected && !staleSelection && (
        <div className="flex flex-wrap items-center gap-2 border-b border-zinc-800 bg-zinc-900/80 px-4 py-2.5">
          <span className="text-xs text-zinc-400">已选 {activeIds.length} 项</span>
          <button
            type="button"
            disabled={batchLoading || !toEnable.length}
            onClick={() => batchAction("enable")}
            className="rounded border border-zinc-700 px-2 py-0.5 text-xs text-emerald-400 hover:bg-zinc-800 disabled:opacity-50"
          >
            启用（{toEnable.length}）
          </button>
          <button
            type="button"
            disabled={batchLoading || !toDisable.length}
            onClick={() => batchAction("disable")}
            className="rounded border border-zinc-700 px-2 py-0.5 text-xs text-amber-400 hover:bg-zinc-800 disabled:opacity-50"
          >
            停用（{toDisable.length}）
          </button>
          <button
            type="button"
            disabled={batchLoading}
            onClick={() => { setBatchTagMode(!batchTagMode); setBatchTags(new Map()); }}
            className="rounded border border-zinc-700 px-2 py-0.5 text-xs text-sky-400 hover:bg-zinc-800"
          >
            设置标签
          </button>
          <button
            type="button"
            disabled={batchLoading}
            onClick={() => batchAction("delete")}
            className="rounded border border-red-800/60 px-2 py-0.5 text-xs text-red-400 hover:bg-red-900/30"
          >
            删除
          </button>
          <button
            type="button"
            onClick={clearSelection}
            className="ml-auto text-xs text-zinc-500 hover:text-zinc-300"
          >
            取消选择
          </button>
        </div>
      )}

      {/* batch tag picker */}
      {someSelected && !staleSelection && batchTagMode && (
        <div className="flex flex-wrap items-center gap-2 border-b border-zinc-800 bg-zinc-950/60 px-4 py-2">
          <span className="text-xs text-zinc-400">所选标签将替换原有标签，留空会清空标签。</span>
          {tags.map((tag) => (
            <button
              key={tag.id}
              type="button"
              aria-pressed={batchTags.get(tag.id) === tag.name}
              disabled={batchLoading || (batchTags.size >= 20 && !batchTags.has(tag.id))}
              onClick={() => toggleBatchTag(tag)}
              className={`rounded-md border px-2 py-0.5 text-xs transition-colors ${
                batchTags.get(tag.id) === tag.name
                  ? "border-sky-600 bg-sky-900/40 text-sky-300"
                  : "border-zinc-700 bg-zinc-800/60 text-zinc-400 hover:text-zinc-200"
              }`}
            >
              {tag.name}
            </button>
          ))}
          {staleTags ? (
            <span role="alert" className="text-xs text-amber-400">
              所选标签已改名或删除。{" "}
              <button type="button" className="text-sky-400 underline" onClick={() => setBatchTags(new Map())}>
                重新选择标签
              </button>
            </span>
          ) : (
            <button
              type="button"
              disabled={batchLoading}
              onClick={() => batchAction("setTags")}
              className="rounded border border-sky-700 bg-sky-900/30 px-2 py-0.5 text-xs text-sky-300 hover:bg-sky-900/50"
            >
              {batchTags.size ? "覆盖标签" : "清空标签"}
            </button>
          )}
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
          <label className="flex items-center gap-3 border-b border-zinc-800 px-4 py-2 text-xs text-zinc-400 sm:hidden">
            <input type="checkbox" checked={allSelected} onChange={toggleAll} />
            全选当前列表（{filtered.length}）
          </label>
          <ul className="divide-y divide-zinc-800 sm:hidden">{filtered.map((r) => (
            <li key={r.target.id} className="flex items-center gap-3 px-4 py-3">
              <input type="checkbox" aria-label={`选择 ${r.target.name}`} checked={selected.has(r.target.id)} onChange={() => toggle(r.target)} />
              <Link href={`/targets/${r.target.id}${qualityOrder === "default" ? "" : "#quality"}`} className="min-w-0 flex-1">
                <strong className="break-all">{r.target.name}</strong>
                <span className="block break-all font-mono text-xs text-zinc-500">
                  {formatProbeAddress(r.target)}
                </span>
                <span className="my-1 block text-xs text-zinc-400">
                  {currentLatency(r)} · 24h 可用率 <Quality24h row={r} order={qualityOrder} />
                </span>
                <LastProbe row={r} now={now} />
              </Link>
              <MobileStatus row={r} />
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
                <th className="table-th">辅助可达性</th>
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
                      onChange={() => toggle(r.target)}
                      className="size-3.5 accent-emerald-500"
                    />
                  </td>
                  <td className="table-td">
                    <div className="space-y-1 whitespace-nowrap">
                      <StatusBadge status={r.monitoringStatus} />
                      <LastProbe row={r} now={now} />
                    </div>
                  </td>
                  <td className="table-td">
                    <Link
                      href={`/targets/${r.target.id}`}
                      className="font-medium text-zinc-100 hover:text-emerald-400"
                    >
                      {r.target.name}
                    </Link>
                    <div className="font-mono text-xs text-zinc-500">
                      {formatProbeAddress(r.target)}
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
                  <td className="table-td font-mono">{currentLatency(r)}</td>
                  <td className="table-td">
                    <Link href={`/targets/${r.target.id}#quality`} className="block hover:text-emerald-400" title="查看服务质量详情">
                      <span className="sr-only">{r.target.name} 的服务质量详情，</span>
                      <Quality24h row={r} order={qualityOrder} />
                    </Link>
                  </td>
                  <td className="table-td"><CertificateCell row={r} /></td>
                  <td className="table-td">
                    {!r.target.enabled || r.gfwVerdict === null ? (
                      <span className="text-zinc-600">&mdash;</span>
                    ) : (
                      <Link href={`/targets/${r.target.id}#reachability`} title="查看辅助检查明细">
                        <Badge tone={r.gfwVerdict === "ok" ? "emerald" : r.gfwVerdict === "suspected_blocked" ? "red" : "zinc"}>
                          {GFW_VERDICT_LABEL[r.gfwVerdict as GfwVerdict] ?? r.gfwVerdict}
                        </Badge>
                      </Link>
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
