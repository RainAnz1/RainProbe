"use client";

import { useEffect, useState, type FormEvent } from "react";
import Link from "next/link";
import { formatDateTime } from "@/lib/format";
import { Badge, Card } from "@/components/ui";
import { scheduleVisibleRefresh } from "@/components/AutoRefresh";
import type { feishuSettingsStatus } from "@/lib/feishu-settings";

const SETTINGS_URL = "/api/admin/alerts/feishu";
type SettingsStatus = ReturnType<typeof feishuSettingsStatus>;
type Feedback = { message: string; error?: boolean };

export function feishuChangePrompt(action: "save" | "clear", secret: string) {
  if (action === "clear") {
    return "确定清除面板中的飞书配置？如已配置环境变量，告警将立即改用其中的机器人，可能发往其他群。没有可用的环境配置时将停止发送飞书告警。";
  }
  // 其他管理员可能已经开启签名。不能用页面打开时的状态推断这次留空是否安全。
  if (!secret.trim()) {
    return "将以无签名方式保存，不会沿用已有密钥。若机器人要求签名，告警会被拒绝。确定保存？";
  }
  return null;
}

export function feishuClearFeedback({ source, ready }: Pick<SettingsStatus, "source" | "ready">): Feedback {
  if (source === "environment") {
    return ready
      ? { message: "已清除面板设置。现已使用环境变量中的机器人，请发送测试通知并核对接收群。" }
      : { message: "已清除面板设置。环境变量中的地址无效，目前无法发送飞书告警。", error: true };
  }
  if (source === "panel") return { message: "仍检测到面板设置，请刷新并核对当前配置。", error: true };
  return { message: "已清除面板设置。当前未配置机器人，已停止发送飞书告警。" };
}

type Delivery = {
  id: number;
  ts: number;
  ok: boolean;
  title: string | null;
  error: string | null;
  dedupKey: string;
  attempt: number;
  nextRetryAt: number | null;
  incidentId: number | null;
  incidentAvailable: boolean;
  targetId: number | null;
  action: string | null;
};

function deliverySummary(row: Delivery, newer: Delivery[]): string {
  if (row.action === "test") return row.ok ? "测试通知 · 单次发送" : "测试通知不自动重试，可手动重新发送";
  if (row.action === "resolved") return row.ok ? "恢复通知 · 单次发送" : "恢复通知仅发送一次，不自动重试";

  const attempt = `第 ${row.attempt} 次发送`;
  if (row.ok || (row.action !== "open" && row.action !== "escalate")) return attempt;

  const retry = newer.find((item) =>
    item.dedupKey === row.dedupKey && item.incidentId === row.incidentId && item.attempt > row.attempt,
  );
  if (retry) return `${attempt} · ${retry.ok ? "后续重试已获飞书确认" : "后续重试仍失败"}`;
  if (row.incidentId != null && newer.some((item) => item.incidentId === row.incidentId && item.action === "resolved")) {
    return `${attempt} · 事件已恢复`;
  }
  if (row.targetId == null || !row.nextRetryAt) return attempt;
  return `${attempt} · 若仍符合告警条件，最早可重试时间为 ${formatDateTime(row.nextRetryAt)}`;
}

export function FeishuSettingsForm() {
  const [status, setStatus] = useState<SettingsStatus | null>(null);
  const [unauthorized, setUnauthorized] = useState(false);
  const [url, setUrl] = useState("");
  const [secret, setSecret] = useState("");
  const [pending, setPending] = useState<"save" | "clear" | "test" | null>(null);
  const [feedback, setFeedback] = useState<Feedback | null>(null);

  const [editing, setEditing] = useState(false);
  const [revision, setRevision] = useState(0);
  const [history, setHistory] = useState<Delivery[] | null>(null);
  const [historyError, setHistoryError] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    let loading = false;
    async function load() {
      if (loading) return;
      loading = true;
      try {
        const response = await fetch("/api/admin/alerts?channel=feishu", {
          signal: controller.signal,
          cache: "no-store",
        });
        if (response.status === 401) {
          setUnauthorized(true);
          return;
        }
        if (!response.ok) throw new Error();
        const data = await response.json();
        if (!controller.signal.aborted) {
          setHistory(data.deliveries);
          setHistoryError(false);
        }
      } catch {
        if (!controller.signal.aborted) setHistoryError(true);
      } finally {
        loading = false;
      }
    }
    void load();
    const stop = scheduleVisibleRefresh(load, 60_000);
    return () => {
      controller.abort();
      stop();
    };
  }, [revision]);
  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        const response = await fetch(SETTINGS_URL, { signal: controller.signal, cache: "no-store" });
        if (response.status === 401) {
          setUnauthorized(true);
        } else if (response.ok) {
          setStatus(await response.json());
        } else {
          throw new Error();
        }
      } catch {
        if (!controller.signal.aborted)
          setFeedback({ message: "无法读取飞书设置，请刷新后重试。", error: true });
      }
    }
    void load();
    return () => controller.abort();
  }, []);

  async function changeSettings(action: "save" | "clear") {
    if (!status || pending) return;
    const prompt = feishuChangePrompt(action, secret);
    if (prompt && !window.confirm(prompt)) return;
    setPending(action);
    setFeedback(null);
    try {
      const response = await fetch(
        SETTINGS_URL,
        action === "save"
          ? {
              method: "PUT",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ url, secret }),
            }
          : { method: "DELETE" },
      );
      if (response.status === 401) {
        setUnauthorized(true);
        return;
      }
      const data = await response.json();
      if (!response.ok) {
        setFeedback({ message: data.error ?? "设置保存失败。", error: true });
        return;
      }
      setStatus(data);
      setEditing(false);
      setUrl("");
      setSecret("");
      setFeedback(action === "clear" ? feishuClearFeedback(data) : { message: "飞书设置已保存，可以发送测试通知。" });
    } catch {
      setFeedback({ message: "无法确认设置是否已变更，请刷新并核对当前配置。", error: true });
    } finally {
      setPending(null);
    }
  }

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void changeSettings("save");
  }

  async function sendTest() {
    setPending("test");
    setFeedback(null);
    try {
      const response = await fetch("/api/admin/alerts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ channel: "feishu" }),
      });
      if (response.status === 401) {
        setUnauthorized(true);
        return;
      }
      const data = await response.json();
      setRevision((value) => value + 1);
      setFeedback(
        response.ok
          ? { message: "飞书已接收测试通知，请在群里查看。" }
          : { message: data.result?.error ?? data.error ?? "测试发送失败。", error: true },
      );
    } catch {
      setFeedback({ message: "请求失败，请重试。", error: true });
    } finally {
      setPending(null);
    }
  }

  const feedbackMessage = feedback ? (
    <p
      role={feedback.error ? "alert" : "status"}
      className={`break-words text-sm ${feedback.error ? "text-red-300" : "text-emerald-300"}`}
    >
      {feedback.message}
    </p>
  ) : null;

  return (
    <Card
      title="飞书群机器人"
      extra={
        status ? (
          <Badge tone={status.ready ? "emerald" : status.configured ? "amber" : "zinc"}>
            {status.ready
              ? status.source === "panel"
                ? "面板已配置"
                : "已通过环境变量配置"
              : status.configured
                ? "配置异常"
                : "未配置"}
          </Badge>
        ) : null
      }
    >
      {unauthorized ? (
        <p className="text-sm text-zinc-400">
          请先
          <Link href="/login" className="mx-1 text-sky-400 hover:underline">
            登录管理面板
          </Link>
          。
        </p>
      ) : status ? (
        <div className="space-y-5">
          {status.ready && (
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                className="btn btn-primary"
                onClick={sendTest}
                disabled={pending !== null || editing}
              >
                {pending === "test" ? "发送中…" : "发送测试通知"}
              </button>
              <button
                type="button"
                className="btn btn-ghost"
                onClick={() => setEditing(!editing)}
                disabled={pending !== null}
              >
                {editing ? "收起配置" : "修改配置"}
              </button>
            </div>
          )}
          {feedbackMessage}
          {(!status.ready || editing) && (
            <form onSubmit={onSubmit} autoComplete="off" className="space-y-4">
              <p className="text-sm text-zinc-400">
                从飞书群的自定义机器人设置复制 Webhook 地址。发送测试时使用已保存的设置。
              </p>
              {status.ready && !status.signed && <p className="text-xs text-zinc-400">当前未启用签名</p>}
              {!status.ready && status.configured ? (
                <p className="text-sm text-amber-300">{status.detail}</p>
              ) : null}
              <div>
                <label htmlFor="feishu-url" className="label">
                  Webhook 地址
                </label>
                <input
                  id="feishu-url"
                  type="password"
                  className="input"
                  required
                  maxLength={200}
                  disabled={pending !== null}
                  value={url}
                  onChange={(event) => setUrl(event.target.value)}
                  placeholder={status.ready ? "更新时请填写完整地址" : "粘贴机器人 Webhook 地址"}
                />
              </div>
              <div>
                <label htmlFor="feishu-secret" className="label">
                  签名密钥（可选）
                </label>
                <input
                  id="feishu-secret"
                  type="password"
                  className="input"
                  maxLength={256}
                  disabled={pending !== null}
                  value={secret}
                  onChange={(event) => setSecret(event.target.value)}
                  placeholder="机器人启用了签名校验时填写"
                />
                {status.signed && (
                  <p className="mt-1 text-xs text-amber-300">当前已启用签名。要保留签名，请重新填写密钥，留空保存将关闭签名。</p>
                )}
              </div>
              <div className="flex flex-wrap gap-2">
                <button type="submit" className="btn btn-primary" disabled={pending !== null || !url.trim()}>
                  {pending === "save" ? "保存中…" : "保存设置"}
                </button>
                {status.source === "panel" ? (
                  <button
                    type="button"
                    className="btn btn-ghost"
                    onClick={() => void changeSettings("clear")}
                    disabled={pending !== null}
                  >
                    {pending === "clear" ? "清除中…" : "清除面板设置"}
                  </button>
                ) : null}
              </div>
            </form>
          )}
          <section className="border-t border-zinc-800 pt-4">
            <h2 className="font-semibold">最近飞书投递</h2>
            {historyError && (
              <p role="alert" className="text-amber-400">
                投递记录加载失败{" "}
                <button type="button" className="underline" onClick={() => setRevision((v) => v + 1)}>
                  重试
                </button>
              </p>
            )}
            {!history?.length && !historyError && (
              <p className="mt-2 text-sm text-zinc-400">{history ? "暂无发送记录" : "正在读取记录…"}</p>
            )}
            <ul className="divide-y divide-zinc-800">
              {history?.slice(0, 20).map((row, index, rows) => (
                <li key={row.id} className="space-y-1 py-3 text-sm">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge tone={row.ok ? "emerald" : "red"}>{row.ok ? "飞书已接收" : "发送失败"}</Badge>
                    {row.title ?? "历史通知"}
                    {row.incidentId != null && (row.incidentAvailable ? (
                      <Link href={`/incidents?id=${row.incidentId}`} prefetch={false} className="text-xs text-sky-400 hover:underline">
                        事件 #{row.incidentId} · 查看通知
                      </Link>
                    ) : (
                      <span className="text-xs text-zinc-400">事件 #{row.incidentId}</span>
                    ))}
                    {row.incidentId != null && row.targetId != null && (
                      <Link href={`/targets/${row.targetId}`} className="text-xs text-sky-400 hover:underline">查看目标诊断 ↗</Link>
                    )}
                  </div>
                  <p className="text-xs text-zinc-400">
                    {formatDateTime(row.ts)}（北京时间） · {deliverySummary(row, rows.slice(0, index))}
                  </p>
                  {row.error && <p className="break-words text-red-300">{row.error}</p>}
                </li>
              ))}
            </ul>
          </section>
        </div>
      ) : (
        (feedbackMessage ?? (
          <p role="status" className="text-sm text-zinc-400">
            正在读取飞书设置…
          </p>
        ))
      )}
    </Card>
  );
}
