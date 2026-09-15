"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Badge } from "@/components/ui";

interface SessionState {
  role: "admin" | "viewer";
  mode: "token" | "read_only" | "insecure_compat";
  authenticated: boolean;
  adminTokenConfigured: boolean;
  previousTokenConfigured: boolean;
}

export default function LoginPage() {
  const router = useRouter();
  const [token, setToken] = useState("");
  const [message, setMessage] = useState<string | null>(null);
  const [isError, setIsError] = useState(false);
  const [busy, setBusy] = useState(false);
  const [session, setSession] = useState<SessionState | null>(null);

  const refreshSession = useCallback(async () => {
    const response = await fetch("/api/auth/session", { cache: "no-store" });
    setSession((await response.json()) as SessionState);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/auth/session", { cache: "no-store", signal: controller.signal })
      .then((response) => response.json())
      .then((value: SessionState) => setSession(value))
      .catch((reason: unknown) => {
        if (reason instanceof DOMException && reason.name === "AbortError") return;
        setMessage("无法读取登录状态");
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
        body: JSON.stringify({ token }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        error?: string;
        remainingAttempts?: number;
        usedPreviousToken?: boolean;
      };
      if (res.ok) {
        setToken("");
        setMessage(data.usedPreviousToken ? "已使用旧令牌登录，请尽快完成轮换" : "管理员登录成功");
        await refreshSession();
        router.refresh();
        return;
      }
      setIsError(true);
      setMessage(
        data.error ??
          (typeof data.remainingAttempts === "number"
            ? `登录失败，还可尝试 ${data.remainingAttempts} 次`
            : "登录失败"),
      );
    } catch {
      setIsError(true);
      setMessage("网络错误，请重试");
    } finally {
      setBusy(false);
    }
  }

  async function onLogout() {
    await fetch("/api/auth/login", { method: "DELETE" }).catch(() => {});
    await refreshSession().catch(() => {});
    router.refresh();
    setIsError(false);
    setMessage("已退出管理员会话");
  }

  const status =
    session?.mode === "insecure_compat"
      ? { label: "不安全兼容模式", tone: "red" as const }
      : session?.role === "admin"
        ? { label: "管理员已登录", tone: "emerald" as const }
        : { label: "只读访问", tone: "amber" as const };

  return (
    <div className="mx-auto max-w-lg space-y-5">
      <div className="flex items-center justify-between gap-3">
        <h1 className="text-lg font-semibold">管理登录</h1>
        <Badge tone={status.tone}>{status.label}</Badge>
      </div>
      <form onSubmit={onSubmit} className="card space-y-4">
        <p className="text-xs leading-relaxed text-zinc-500">
          未登录用户可查看监控数据，新增、编辑、删除、立即检测和备份管理需要管理员权限。
          登录后浏览器只保存签名会话，不保存原始令牌，会话最长 30 天。
        </p>
        {!session?.adminTokenConfigured ? (
          <p className="rounded-md border border-amber-800/50 bg-amber-950/30 p-3 text-xs leading-relaxed text-amber-300">
            服务端尚未设置 ADMIN_TOKEN，当前所有管理操作默认拒绝。请先在部署环境配置强随机令牌并重启 Web 容器。
          </p>
        ) : null}
        <div>
          <label className="label" htmlFor="login-token">
            管理令牌（ADMIN_TOKEN）
          </label>
          <input
            id="login-token"
            className="input font-mono"
            type="password"
            autoComplete="current-password"
            value={token}
            onChange={(e) => setToken(e.target.value)}
            disabled={!session?.adminTokenConfigured || busy}
            required
          />
        </div>
        {message ? <p className={`text-sm ${isError ? "text-red-400" : "text-emerald-400"}`}>{message}</p> : null}
        <div className="flex gap-2">
          <button type="submit" disabled={busy || !session?.adminTokenConfigured} className="btn btn-primary flex-1">
            {busy ? "验证中…" : "登录管理员"}
          </button>
          <button type="button" onClick={onLogout} disabled={busy || session?.role !== "admin"} className="btn btn-ghost">
            退出登录
          </button>
        </div>
      </form>

      <div className="card space-y-2 text-xs leading-relaxed text-zinc-500">
        <h2 className="text-sm font-semibold text-zinc-200">管理员令牌轮换</h2>
        <p>1. 生成新的强随机令牌，将新值写入 ADMIN_TOKEN，旧值临时写入 ADMIN_TOKEN_PREVIOUS。</p>
        <p>2. 重启 Web，使用新令牌登录并确认管理操作正常。</p>
        <p>3. 清空 ADMIN_TOKEN_PREVIOUS 后再次重启；旧令牌和由它签发的会话随即失效。</p>
        {session?.previousTokenConfigured ? <p className="text-amber-300">当前仍启用了旧令牌过渡，请完成验证后及时移除。</p> : null}
      </div>
    </div>
  );
}
