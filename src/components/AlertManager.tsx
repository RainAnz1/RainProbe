"use client";

import { useCallback, useEffect, useState } from "react";
import { Badge, Card } from "@/components/ui";

type ChannelId = "telegram" | "email" | "webhook" | "feishu";

interface ChannelStatus {
  id: ChannelId;
  label: string;
  configured: boolean;
  ready: boolean;
  detail: string;
  signed?: boolean;
}

interface Delivery {
  id: number;
  dedupKey: string;
  channel: ChannelId;
  ok: boolean;
  error: string | null;
  attempt: number;
  nextRetryAt: number | null;
  ts: number;
}

interface AlertData {
  channels: ChannelStatus[];
  deliveries: Delivery[];
}

async function responseError(response: Response): Promise<string> {
  const data = (await response.json().catch(() => null)) as { error?: string } | null;
  return response.status === 401
    ? "需要管理员权限，请先登录。"
    : (data?.error ?? `请求失败（HTTP ${response.status}）`);
}

async function loadAlerts(): Promise<AlertData> {
  const response = await fetch("/api/admin/alerts", { cache: "no-store" });
  if (!response.ok) throw new Error(await responseError(response));
  return response.json() as Promise<AlertData>;
}

function timeText(ts: number | null): string {
  return ts ? new Date(ts * 1000).toLocaleString("zh-CN", { hour12: false }) : "—";
}

export function AlertManager() {
  const [data, setData] = useState<AlertData | null>(null);
  const [busy, setBusy] = useState<ChannelId | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setData(await loadAlerts());
  }, []);

  useEffect(() => {
    let active = true;
    loadAlerts().then(
      (next) => {
        if (active) setData(next);
      },
      (reason: unknown) => {
        if (active) setError(reason instanceof Error ? reason.message : String(reason));
      },
    );
    return () => {
      active = false;
    };
  }, []);

  async function testChannel(channel: ChannelStatus) {
    setBusy(channel.id);
    setError(null);
    setNotice(null);
    try {
      const response = await fetch("/api/admin/alerts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ channel: channel.id }),
      });
      if (!response.ok) throw new Error(await responseError(response));
      setNotice(`${channel.label} 测试通知发送成功。`);
      await refresh();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
      await refresh().catch(() => undefined);
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="space-y-6">
      <Card title="告警渠道状态">
        {!data ? (
          <p className="text-sm text-zinc-500">正在读取告警配置…</p>
        ) : (
          <div className="grid gap-3 md:grid-cols-2 lg:grid-cols-4">
            {data.channels.map((channel) => (
              <div key={channel.id} className="rounded-lg border border-zinc-800 bg-zinc-950/40 p-4">
                <div className="flex items-center justify-between gap-3">
                  <h3 className="font-medium text-zinc-200">{channel.label}</h3>
                  <Badge tone={channel.ready ? "emerald" : channel.configured ? "amber" : "zinc"}>
                    {channel.ready ? "可用" : channel.configured ? "配置不完整" : "未配置"}
                  </Badge>
                </div>
                <p className="mt-2 min-h-10 text-xs leading-5 text-zinc-500">
                  {channel.detail}
                  {(channel.id === "webhook" || channel.id === "feishu") && channel.ready ? ` · ${channel.signed ? "已启用签名" : "未启用签名"}` : ""}
                </p>
                <button
                  type="button"
                  className="btn mt-3 w-full"
                  disabled={!channel.ready || busy !== null}
                  onClick={() => testChannel(channel)}
                >
                  {busy === channel.id ? "发送中…" : "发送测试通知"}
                </button>
              </div>
            ))}
          </div>
        )}
        {notice ? <p className="mt-4 rounded border border-emerald-800 bg-emerald-950/30 p-3 text-sm text-emerald-300">{notice}</p> : null}
        {error ? <p className="mt-4 rounded border border-red-900 bg-red-950/40 p-3 text-sm text-red-300">{error}</p> : null}
      </Card>

      <Card title="最近 100 条发送记录">
        {data?.deliveries.length ? (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[860px] text-sm">
              <thead className="border-b border-zinc-800 text-left text-xs text-zinc-500">
                <tr>
                  <th className="py-2 pr-3">发送时间</th>
                  <th className="px-3 py-2">渠道</th>
                  <th className="px-3 py-2">结果</th>
                  <th className="px-3 py-2">尝试</th>
                  <th className="px-3 py-2">失败原因</th>
                  <th className="py-2 pl-3">最早重试</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-800/70">
                {data.deliveries.map((delivery) => (
                  <tr key={delivery.id}>
                    <td className="whitespace-nowrap py-3 pr-3 text-xs text-zinc-400">{timeText(delivery.ts)}</td>
                    <td className="px-3 py-3">{delivery.channel}</td>
                    <td className="px-3 py-3"><Badge tone={delivery.ok ? "emerald" : "red"}>{delivery.ok ? "成功" : "失败"}</Badge></td>
                    <td className="px-3 py-3 font-mono text-xs text-zinc-400">#{delivery.attempt}</td>
                    <td className="max-w-sm truncate px-3 py-3 text-xs text-zinc-400" title={delivery.error ?? undefined}>{delivery.error ?? "—"}</td>
                    <td className="whitespace-nowrap py-3 pl-3 text-xs text-zinc-400">{delivery.ok ? "—" : timeText(delivery.nextRetryAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="text-sm text-zinc-500">暂无告警发送记录。</p>
        )}
      </Card>
    </div>
  );
}
