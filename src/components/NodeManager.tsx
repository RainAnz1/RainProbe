"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { formatPercent } from "@/lib/format";

interface NodeMetrics {
  ts: number;
  isFresh: boolean;
  cpuPct: number | null;
  memUsedPct: number | null;
  diskMaxUsedPct: number | null;
  load1: number | null;
}

interface Node {
  id: string;
  name: string;
  region: string;
  isp: string;
  isBuiltin: boolean;
  enabled: boolean;
  lastSeenAt: number | null;
  registeredAt: number;
  ipAddress: string;
  version: string;
  isOnline: boolean;
  metrics: NodeMetrics | null;
}

const REGION_LABEL: Record<string, string> = {
  cn: "国内",
  overseas: "海外",
  "": "未分类",
};

async function responseError(response: Response): Promise<string> {
  const data = (await response.json().catch(() => null)) as { error?: string } | null;
  return response.status === 401
    ? "需要管理授权，请先前往管理登录页面。"
    : (data?.error ?? `请求失败（HTTP ${response.status}）`);
}

async function fetchNodes(): Promise<Node[]> {
  const response = await fetch("/api/agent/nodes", { cache: "no-store" });
  if (!response.ok) throw new Error(await responseError(response));
  const data = (await response.json()) as { nodes: Node[] };
  return data.nodes;
}

function formatSeen(ts: number | null): string {
  if (!ts) return "从未上报";
  const diff = Math.floor(Date.now() / 1000) - ts;
  if (diff < 60) return `${diff} 秒前`;
  if (diff < 3600) return `${Math.floor(diff / 60)} 分钟前`;
  if (diff < 86_400) return `${Math.floor(diff / 3600)} 小时前`;
  return `${Math.floor(diff / 86_400)} 天前`;
}

/** 与节点对比卡片同一套色阶：<70% 正常、70–90% 注意、>90% 危险。 */
function usageClass(pct: number | null): string {
  if (pct === null) return "text-zinc-500";
  if (pct > 90) return "text-red-300";
  if (pct >= 70) return "text-amber-300";
  return "text-emerald-300";
}

function MetricsLine({ metrics }: { metrics: NodeMetrics | null }) {
  if (!metrics) {
    return (
      <div className="mt-1 text-xs text-zinc-600">
        未上报主机指标
      </div>
    );
  }
  return (
    <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
      <span className="text-zinc-500">
        CPU <span className={usageClass(metrics.cpuPct)}>{formatPercent(metrics.cpuPct, 0)}</span>
      </span>
      <span className="text-zinc-500">
        内存{" "}
        <span className={usageClass(metrics.memUsedPct)}>{formatPercent(metrics.memUsedPct, 0)}</span>
      </span>
      <span className="text-zinc-500">
        磁盘{" "}
        <span className={usageClass(metrics.diskMaxUsedPct)}>
          {formatPercent(metrics.diskMaxUsedPct, 0)}
        </span>
      </span>
      <span className="text-zinc-500">
        负载 <span className="text-zinc-300">{metrics.load1?.toFixed(2) ?? "—"}</span>
      </span>
      {!metrics.isFresh ? (
        <span className="rounded bg-zinc-800 px-1.5 py-0.5 text-zinc-500">陈旧</span>
      ) : null}
    </div>
  );
}

export function NodeManager() {
  const [nodes, setNodes] = useState<Node[]>([]);
  const [name, setName] = useState("");
  const [region, setRegion] = useState("cn");
  const [isp, setIsp] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [newToken, setNewToken] = useState<{ nodeId: string; token: string; name: string } | null>(
    null,
  );

  const refresh = useCallback(async () => {
    setNodes(await fetchNodes());
  }, []);

  useEffect(() => {
    let active = true;
    fetchNodes().then(
      (items) => {
        if (active) setNodes(items);
      },
      (reason) => {
        if (active) setError(reason instanceof Error ? reason.message : String(reason));
      },
    );
    return () => {
      active = false;
    };
  }, []);

  async function registerNode(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const response = await fetch("/api/agent/register", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, region, isp }),
      });
      if (!response.ok) throw new Error(await responseError(response));
      const data = (await response.json()) as { nodeId: string; token: string; name: string };
      setNewToken(data);
      setName("");
      setIsp("");
      await refresh();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  }

  async function patchNode(id: string, body: Record<string, unknown>) {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch(`/api/agent/nodes/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!response.ok) throw new Error(await responseError(response));
      await refresh();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  }

  async function rotateToken(node: Node) {
    if (!window.confirm(`轮换“${node.name}”的 Token？旧 Token 会立即失效。`)) return;
    setBusy(true);
    setError(null);
    try {
      const response = await fetch(`/api/agent/nodes/${node.id}/rotate-token`, { method: "POST" });
      if (!response.ok) throw new Error(await responseError(response));
      const data = (await response.json()) as { token: string };
      setNewToken({ nodeId: node.id, token: data.token, name: node.name });
      await refresh();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  }

  async function deleteNode(node: Node) {
    if (!window.confirm(`确定删除节点“${node.name}”吗？该节点已上报的历史数据会保留。`)) return;
    setBusy(true);
    setError(null);
    try {
      const response = await fetch(`/api/agent/nodes/${node.id}`, { method: "DELETE" });
      if (!response.ok) throw new Error(await responseError(response));
      await refresh();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-5">
      <form className="flex flex-wrap gap-2" onSubmit={registerNode}>
        <input
          className="input min-w-40 flex-1"
          value={name}
          onChange={(event) => setName(event.target.value)}
          placeholder="节点名称，例如：杭州电信"
          maxLength={64}
          required
        />
        <select
          className="input w-32 shrink-0"
          value={region}
          onChange={(event) => setRegion(event.target.value)}
        >
          <option value="cn">国内</option>
          <option value="overseas">海外</option>
          <option value="">未分类</option>
        </select>
        <input
          className="input w-40 shrink-0"
          value={isp}
          onChange={(event) => setIsp(event.target.value)}
          placeholder="运营商（可选）"
          maxLength={32}
        />
        <button className="btn btn-primary shrink-0" disabled={busy} type="submit">
          注册节点
        </button>
      </form>

      {error ? (
        <p className="rounded border border-red-900 bg-red-950/40 p-3 text-sm text-red-300">{error}</p>
      ) : null}

      {newToken ? (
        <div className="rounded border border-amber-900 bg-amber-950/30 p-4">
          <p className="text-sm text-amber-200">
            节点「{newToken.name}」的 Token 仅显示这一次，请立即保存：
          </p>
          <pre className="mt-2 overflow-x-auto rounded bg-zinc-950 p-3 font-mono text-xs text-zinc-200">
            {newToken.token}
          </pre>
          <p className="mt-2 text-xs text-amber-200/80">
            在探测节点机器上运行：
            <code className="ml-1 font-mono">
              AGENT_SERVER_URL=&lt;服务器地址&gt; AGENT_TOKEN=&lt;上面的 Token&gt; npx tsx agent/index.ts
            </code>
          </p>
          <button className="btn mt-3" onClick={() => setNewToken(null)}>
            我已保存
          </button>
        </div>
      ) : null}

      <div className="divide-y divide-zinc-800 rounded-lg border border-zinc-800">
        {nodes.map((node) => (
          <div key={node.id} className="flex flex-wrap items-center gap-3 px-4 py-3">
            <div className="min-w-56 flex-1">
              <div className="flex items-center gap-2 text-sm text-zinc-200">
                <span
                  className={`inline-block h-2 w-2 rounded-full ${
                    node.isOnline ? "bg-emerald-400" : "bg-zinc-600"
                  }`}
                />
                {node.name}
                {node.isBuiltin ? (
                  <span className="rounded bg-zinc-800 px-1.5 py-0.5 text-xs text-zinc-400">内置</span>
                ) : null}
                {!node.enabled ? (
                  <span className="rounded bg-zinc-800 px-1.5 py-0.5 text-xs text-zinc-500">已停用</span>
                ) : null}
              </div>
              <div className="mt-0.5 text-xs text-zinc-500">
                {REGION_LABEL[node.region] ?? node.region}
                {node.isp ? ` · ${node.isp}` : ""}
                {node.ipAddress ? ` · ${node.ipAddress}` : ""} · 最后上报 {formatSeen(node.lastSeenAt)}
              </div>
              <MetricsLine metrics={node.metrics} />
            </div>
            <Link className="btn" href={`/nodes/${encodeURIComponent(node.id)}`}>
              详情 →
            </Link>
            <button
              className="btn"
              disabled={busy}
              onClick={() => patchNode(node.id, { enabled: !node.enabled })}
            >
              {node.enabled ? "停用" : "启用"}
            </button>
            {!node.isBuiltin ? (
              <>
                <button className="btn" disabled={busy} onClick={() => rotateToken(node)}>
                  轮换 Token
                </button>
                <button className="btn text-red-300" disabled={busy} onClick={() => deleteNode(node)}>
                  删除
                </button>
              </>
            ) : null}
          </div>
        ))}
        {nodes.length === 0 ? (
          <div className="px-4 py-10 text-center text-sm text-zinc-500">暂无探测节点。</div>
        ) : null}
      </div>
    </div>
  );
}
