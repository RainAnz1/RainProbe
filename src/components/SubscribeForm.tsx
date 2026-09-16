"use client";

import { useState, type FormEvent } from "react";

export function SubscribeForm() {
  const [email, setEmail] = useState("");
  const [status, setStatus] = useState<"idle" | "sending" | "ok" | "error">("idle");
  const [message, setMessage] = useState("");

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    const trimmed = email.trim();
    if (!trimmed) return;

    setStatus("sending");
    try {
      const res = await fetch("/api/status/subscribe", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: trimmed }),
      });
      const data = await res.json();
      if (res.ok) {
        setStatus("ok");
        setMessage(data.message ?? "确认邮件已发送，请查收邮箱。");
        setEmail("");
      } else {
        setStatus("error");
        setMessage(data.error ?? "订阅失败，请稍后重试。");
      }
    } catch {
      setStatus("error");
      setMessage("网络错误，请稍后重试。");
    }
  }

  return (
    <form onSubmit={handleSubmit} className="flex flex-wrap items-center gap-2">
      <input
        type="email"
        required
        placeholder="your@email.com"
        value={email}
        onChange={(e) => {
          setEmail(e.target.value);
          if (status !== "idle" && status !== "sending") setStatus("idle");
        }}
        className="h-9 flex-1 min-w-[200px] rounded-lg border border-zinc-700 bg-zinc-800/80 px-3 text-sm text-zinc-200 placeholder:text-zinc-500 focus:border-zinc-500 focus:outline-none"
      />
      <button
        type="submit"
        disabled={status === "sending"}
        className="h-9 rounded-lg bg-zinc-700 px-4 text-sm font-medium text-zinc-200 hover:bg-zinc-600 disabled:opacity-50"
      >
        {status === "sending" ? "提交中…" : "订阅"}
      </button>
      {status === "ok" && <p className="w-full text-xs text-emerald-400">{message}</p>}
      {status === "error" && <p className="w-full text-xs text-red-400">{message}</p>}
    </form>
  );
}
