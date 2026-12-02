"use client";

import { useEffect, useState, type FormEvent } from "react";
import Link from "next/link";
import { formatDateTime } from "@/lib/format";
import { Badge, Card } from "@/components/ui";
import type { feishuSettingsStatus } from "@/lib/feishu-settings";

const SETTINGS_URL = "/api/admin/alerts/feishu";
type SettingsStatus = ReturnType<typeof feishuSettingsStatus>;

type Delivery = {
  id: number;
  ts: number;
  ok: boolean;
  title: string | null;
  error: string | null;
  dedupKey: string;
  attempt: number;
  nextRetryAt: number | null;
};

export function FeishuSettingsForm() {
  const [status, setStatus] = useState<SettingsStatus | null>(null);
  const [unauthorized, setUnauthorized] = useState(false);
  const [url, setUrl] = useState("");
  const [secret, setSecret] = useState("");
  const [pending, setPending] = useState<"save" | "clear" | "test" | null>(null);
  const [feedback, setFeedback] = useState<{ message: string; error?: boolean } | null>(null);

  const [editing, setEditing] = useState(false);
  const [revision, setRevision] = useState(0);
  const [history, setHistory] = useState<Delivery[] | null>(null);
  const [historyError, setHistoryError] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    async function load() {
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
      }
    }
    void load();
    const timer = setInterval(load, 60_000);
    return () => {
      controller.abort();
      clearInterval(timer);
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
      setFeedback({ message: action === "save" ? "飞书设置已保存，可以发送测试通知。" : "已清除面板设置。" });
    } catch {
      setFeedback({ message: "请求失败，请重试。", error: true });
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
              {status.ready ? (
                <p className="text-xs text-zinc-400">签名校验{status.signed ? "已启用" : "未启用"}</p>
              ) : null}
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
              {history?.slice(0, 20).map((row) => (
                <li key={row.id} className="space-y-1 py-3 text-sm">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge tone={row.ok ? "emerald" : "red"}>{row.ok ? "飞书已接收" : "发送失败"}</Badge>
                    {row.title ?? "历史通知"}
                  </div>
                  <p className="text-xs text-zinc-400">
                    {formatDateTime(row.ts)}（北京时间） · 第 {row.attempt} 次发送
                  </p>
                  {row.error && <p className="break-words text-red-300">{row.error}</p>}
                  {!row.ok && row.nextRetryAt && !row.dedupKey.startsWith("test:") && (
                    <p className="text-xs text-zinc-400">最早可重试 {formatDateTime(row.nextRetryAt)}</p>
                  )}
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
