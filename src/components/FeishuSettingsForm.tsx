"use client";

import { useEffect, useState, type FormEvent } from "react";
import Link from "next/link";
import { Badge, Card } from "@/components/ui";
import type { feishuSettingsStatus } from "@/lib/feishu-settings";

const SETTINGS_URL = "/api/admin/alerts/feishu";
type SettingsStatus = ReturnType<typeof feishuSettingsStatus>;

export function FeishuSettingsForm() {
  const [status, setStatus] = useState<SettingsStatus | null>(null);
  const [unauthorized, setUnauthorized] = useState(false);
  const [url, setUrl] = useState("");
  const [secret, setSecret] = useState("");
  const [pending, setPending] = useState<"save" | "clear" | "test" | null>(null);
  const [feedback, setFeedback] = useState<{ message: string; error?: boolean } | null>(null);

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
        if (!controller.signal.aborted) setFeedback({ message: "无法读取飞书设置，请刷新后重试。", error: true });
      }
    }
    void load();
    return () => controller.abort();
  }, []);

  async function changeSettings(action: "save" | "clear") {
    setPending(action);
    setFeedback(null);
    try {
      const response = await fetch(SETTINGS_URL, action === "save" ? {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url, secret }),
      } : { method: "DELETE" });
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
      setFeedback(response.ok
        ? { message: "飞书已接收测试通知，请在群里查看。" }
        : { message: data.result?.error ?? data.error ?? "测试发送失败。", error: true });
    } catch {
      setFeedback({ message: "请求失败，请重试。", error: true });
    } finally {
      setPending(null);
    }
  }

  const feedbackMessage = feedback ? (
    <p role={feedback.error ? "alert" : "status"} className={`break-words text-sm ${feedback.error ? "text-red-300" : "text-emerald-300"}`}>
      {feedback.message}
    </p>
  ) : null;

  return (
    <Card
      title="飞书群机器人"
      extra={status ? (
        <Badge tone={status.ready ? "emerald" : status.configured ? "amber" : "zinc"}>
          {status.ready ? (status.source === "panel" ? "面板已配置" : "已通过环境变量配置") : status.configured ? "配置异常" : "未配置"}
        </Badge>
      ) : null}
    >
      {unauthorized ? (
        <p className="text-sm text-zinc-400">
          请先<Link href="/login" className="mx-1 text-sky-400 hover:underline">登录管理面板</Link>。
        </p>
      ) : status ? (
        <form onSubmit={onSubmit} autoComplete="off" className="space-y-4">
          <p className="text-sm text-zinc-400">
            从飞书群的自定义机器人设置复制 Webhook 地址。发送测试时使用已保存的设置。
          </p>
          {status.ready ? <p className="text-xs text-zinc-400">签名校验{status.signed ? "已启用" : "未启用"}</p> : null}
          {!status.ready && status.configured ? <p className="text-sm text-amber-300">{status.detail}</p> : null}
          <div>
            <label htmlFor="feishu-url" className="label">Webhook 地址</label>
            <input
              id="feishu-url" type="password" className="input"
              required maxLength={200} disabled={pending !== null}
              value={url} onChange={(event) => setUrl(event.target.value)}
              placeholder={status.ready ? "更新时请填写完整地址" : "粘贴机器人 Webhook 地址"}
            />
          </div>
          <div>
            <label htmlFor="feishu-secret" className="label">签名密钥（可选）</label>
            <input
              id="feishu-secret" type="password" className="input"
              maxLength={256} disabled={pending !== null}
              value={secret} onChange={(event) => setSecret(event.target.value)}
              placeholder="机器人启用了签名校验时填写"
            />
          </div>
          <div className="flex flex-wrap gap-2">
            <button type="submit" className="btn btn-primary" disabled={pending !== null || !url.trim()}>
              {pending === "save" ? "保存中…" : "保存设置"}
            </button>
            <button type="button" className="btn btn-ghost" onClick={sendTest} disabled={pending !== null || !status.ready}>
              {pending === "test" ? "发送中…" : "发送测试通知"}
            </button>
            {status.source === "panel" ? (
              <button type="button" className="btn btn-ghost" onClick={() => void changeSettings("clear")} disabled={pending !== null}>
                {pending === "clear" ? "清除中…" : "清除面板设置"}
              </button>
            ) : null}
          </div>
          {feedbackMessage}
        </form>
      ) : feedbackMessage ?? <p role="status" className="text-sm text-zinc-400">正在读取飞书设置…</p>}
    </Card>
  );
}
