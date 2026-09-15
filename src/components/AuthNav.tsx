"use client";

import Link from "next/link";
import { useEffect, useState } from "react";

interface SessionState {
  role: "admin" | "viewer";
  mode: "disabled" | "token" | "read_only" | "insecure_compat";
  authenticated: boolean;
}

export function AuthNav() {
  const [session, setSession] = useState<SessionState | null>(null);

  useEffect(() => {
    fetch("/api/auth/session", { cache: "no-store" })
      .then((response) => response.json())
      .then((value: SessionState) => setSession(value))
      .catch(() => setSession(null));
  }, []);

  const isAdmin = session?.role === "admin";
  // 未启用登录时不展示任何权限徽章和登录入口，界面上不再有「登录」这个概念。
  const authDisabled = session?.mode === "disabled";
  const label =
    session?.mode === "insecure_compat"
      ? "不安全管理模式"
      : isAdmin
        ? "管理员"
        : session?.mode === "read_only"
          ? "只读 · 未配置令牌"
          : "只读 · 登录";
  const color =
    session?.mode === "insecure_compat"
      ? "border-red-800/60 bg-red-950/50 text-red-300"
      : isAdmin
        ? "border-emerald-800/60 bg-emerald-950/50 text-emerald-300"
        : "border-amber-800/60 bg-amber-950/50 text-amber-300";

  return (
    <div className="ml-auto flex items-center gap-2">
      {authDisabled ? null : (
        <Link href="/login" className={`rounded-md border px-2 py-1 text-xs ${color}`}>
          {session ? label : "检查权限…"}
        </Link>
      )}
      {isAdmin ? (
        <Link href="/targets/new" className="btn btn-primary">
          + 添加监控
        </Link>
      ) : null}
    </div>
  );
}
