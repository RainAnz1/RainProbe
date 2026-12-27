"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition, type FormEvent } from "react";

interface Props {
  intervalMinutes: number;
  minMinutes: number;
  maxMinutes: number;
}

export function ProbeSettingsForm({ intervalMinutes, minMinutes, maxMinutes }: Props) {
  const router = useRouter();
  const [draft, setDraft] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [refreshing, startTransition] = useTransition();
  const [feedback, setFeedback] = useState<{ text: string; status: "ok" | "error" | "unauthorized"; saved?: number } | null>(null);
  const value = draft ?? String(intervalMinutes);
  const busy = saving || refreshing;

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setSaving(true);
    setFeedback(null);
    try {
      const response = await fetch("/api/admin/probe-settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ intervalMinutes: Number(value) }),
      });
      const data: { intervalMinutes?: number; error?: string } = await response.json();
      if (!response.ok) {
        setFeedback(response.status === 401
          ? { text: "保存设置需要管理员权限。", status: "unauthorized" }
          : { text: data.error ?? "探测设置保存失败。", status: "error" });
        return;
      }
      if (data.intervalMinutes !== Number(value)) throw new Error();
      // 刷新完成前保留刚刚提交的值，避免闪回旧的探测间隔。
      startTransition(() => {
        setDraft(null);
        setFeedback({ text: `已保存，每 ${data.intervalMinutes} 分钟探测一次。`, status: "ok", saved: data.intervalMinutes });
        router.refresh();
      });
    } catch {
      setFeedback({ text: "无法确认是否已保存，请刷新后核对探测间隔。", status: "error" });
    } finally {
      setSaving(false);
    }
  }

  return (
    <form onSubmit={save} className="space-y-3">
      <div className="flex flex-wrap items-end gap-3">
        <div>
          <label htmlFor="probe-interval" className="label">探测间隔（分钟）</label>
          <input
            id="probe-interval"
            className="input max-w-40 scroll-mt-40"
            type="number"
            inputMode="numeric"
            required
            min={minMinutes}
            max={maxMinutes}
            step={1}
            value={value}
            disabled={busy}
            aria-describedby="probe-interval-help"
            onChange={(event) => { setDraft(event.target.value); setFeedback(null); }}
          />
        </div>
        <button type="submit" className="btn btn-primary" disabled={busy || Number(value) === intervalMinutes}>
          {busy ? "保存中…" : "保存"}
        </button>
      </div>
      <p id="probe-interval-help" className="text-xs text-zinc-400">
        设置所有目标的 TCP、ICMP 和 HTTP 自动探测间隔。可填 {minMinutes}–{maxMinutes} 分钟，SSL 证书按独立周期检查。
      </p>
      {feedback && (feedback.status !== "ok" || feedback.saved === intervalMinutes) ? (
        <p role={feedback.status === "ok" ? "status" : "alert"} className={feedback.status === "ok" ? "text-sm text-emerald-300" : "text-sm text-red-300"}>
          {feedback.text}
          {feedback.status === "unauthorized" ? <Link className="ml-2 underline" href="/login">登录</Link> : null}
        </p>
      ) : null}
    </form>
  );
}
