"use client";

import { useEffect, useState } from "react";
import Link from "next/link";

interface SessionState {
  role: "admin" | "viewer";
  mode: "disabled" | "token" | "read_only" | "insecure_compat";
  authenticated: boolean;
  adminTokenConfigured: boolean;
  previousTokenConfigured: boolean;
}

export default function LoginPage() {
  const [username, setUsername] = useState("");
  const [token, setToken] = useState("");
  const [message, setMessage] = useState<string | null>(null);
  const [isError, setIsError] = useState(false);
  const [busy, setBusy] = useState(false);
  const [session, setSession] = useState<SessionState | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/auth/session", { cache: "no-store", signal: controller.signal })
      .then((response) => {
        if (!response.ok) throw new Error();
        return response.json();
      })
      .then((value: SessionState) => setSession(value))
      .catch((reason: unknown) => {
        if (reason instanceof DOMException && reason.name === "AbortError") return;
        setIsError(true);
        setMessage("无法读取登录状态，请刷新页面重试");
      });
    return () => controller.abort();
  }, []);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMessage(null);
    setIsError(false);
    try {
      const res = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username, password: token }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        error?: string;
        remainingAttempts?: number;
        usedPreviousToken?: boolean;
      };
      if (res.ok) {
        setToken("");
        setMessage(data.usedPreviousToken ? "已使用旧令牌登录，请尽快完成轮换" : "管理员登录成功");
        const next = new URLSearchParams(window.location.search).get("next");
        const destination =
          next && /^\/(?:targets(?:\/\d+(?:\/edit)?|\/new)|incidents|alerts|tags|system|security)$/.test(next)
            ? next
            : "/";
        const hash = window.location.hash;
        const section = /^\/targets\/\d+$/.test(destination) && (hash === "#reachability" || hash === "#quality");
        window.location.assign(section ? destination + hash : destination);
        return;
      }
      setIsError(true);
      const reason = data.error ?? "登录失败";
      setMessage(typeof data.remainingAttempts !== "number" ? reason
        : data.remainingAttempts > 0 ? `${reason}，还可尝试 ${data.remainingAttempts} 次`
        : `${reason}，已达到尝试上限，请稍后重试`);
    } catch {
      setIsError(true);
      setMessage("网络错误，请重试");
    } finally {
      setBusy(false);
    }
  }

  async function onLogout() {
    setBusy(true);
    try {
      const response = await fetch("/api/auth/login", { method: "DELETE" });
      if (!response.ok) throw new Error();
      window.location.replace("/login");
    } catch {
      setIsError(true);
      setMessage("退出失败，请重试");
      setBusy(false);
    }
  }

  return (
    <main className="mx-auto max-w-md px-5 py-16">
      <p className="mb-8 font-semibold text-emerald-400">RainProbe</p>
      <h1 className="text-2xl font-semibold">管理登录</h1>
      {session?.mode === "disabled" || session?.authenticated ? (
        <div className="mt-6 space-y-4">
          <p>{session.authenticated ? "已登录管理员账号" : "此实例使用内网免登录模式"}</p>
          <Link href="/" className="btn btn-primary">
            进入控制台
          </Link>
          {session.authenticated && (
            <button className="btn btn-ghost" disabled={busy} onClick={onLogout}>
              退出登录
            </button>
          )}
        </div>
      ) : (
        <form onSubmit={onSubmit} className="mt-6 space-y-5">
          <p className="text-sm text-zinc-400">默认账号为 admin，密码为部署时设置的 ADMIN_TOKEN。</p>
          <label className="block">
            账号
            <input
              className="input mt-1"
              autoComplete="username"
              autoCapitalize="none"
              spellCheck={false}
              required
              value={username}
              onChange={(e) => setUsername(e.target.value)}
            />
          </label>
          <label className="block">
            密码
            <input
              className="input mt-1"
              type="password"
              autoComplete="current-password"
              required
              value={token}
              onChange={(e) => setToken(e.target.value)}
            />
          </label>
          {session && !session.adminTokenConfigured && (
            <p className="text-sm text-amber-400">管理员需在部署环境设置 ADMIN_TOKEN 后才能登录。</p>
          )}
          <button className="btn btn-primary w-full" disabled={!session?.adminTokenConfigured || busy}>
            {busy ? "验证中…" : "登录"}
          </button>
        </form>
      )}
      {message && (
        <p role="status" className={isError ? "mt-4 text-red-400" : "mt-4 text-emerald-400"}>
          {message}
        </p>
      )}
    </main>
  );
}
