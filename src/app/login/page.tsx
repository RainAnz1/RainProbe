"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

export default function LoginPage() {
  const router = useRouter();
  const [token, setToken] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token }),
      });
      if (res.ok) {
        router.push("/");
        router.refresh();
        return;
      }
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      setError(data.error ?? "登录失败");
    } catch {
      setError("网络错误，请重试");
    } finally {
      setBusy(false);
    }
  }

  async function onLogout() {
    await fetch("/api/auth/login", { method: "DELETE" }).catch(() => {});
    router.refresh();
    setError("已清除本机的管理令牌 Cookie");
  }

  return (
    <div className="mx-auto max-w-sm">
      <h1 className="mb-6 text-lg font-semibold">管理登录</h1>
      <form onSubmit={onSubmit} className="card space-y-4">
        <p className="text-xs leading-relaxed text-zinc-500">
          服务端设置了 ADMIN_TOKEN 时，添加 / 编辑 / 删除 / 立即检测需要先在此输入管理令牌
          （登录状态以 HttpOnly Cookie 保存 30 天）。未设置 ADMIN_TOKEN 的实例无需登录。
        </p>
        <div>
          <label className="label" htmlFor="login-token">
            管理令牌（ADMIN_TOKEN）
          </label>
          <input
            id="login-token"
            className="input font-mono"
            type="password"
            value={token}
            onChange={(e) => setToken(e.target.value)}
            required
          />
        </div>
        {error ? <p className="text-sm text-red-400">{error}</p> : null}
        <div className="flex gap-2">
          <button type="submit" disabled={busy} className="btn btn-primary flex-1">
            {busy ? "验证中…" : "解锁管理操作"}
          </button>
          <button type="button" onClick={onLogout} className="btn btn-ghost">
            清除 Cookie
          </button>
        </div>
      </form>
    </div>
  );
}
