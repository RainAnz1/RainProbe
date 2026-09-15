"use client";

import { useEffect, useState } from "react";
import { Badge, Card } from "@/components/ui";

interface SessionState {
  role: "admin" | "viewer";
  mode: "disabled" | "token" | "read_only" | "insecure_compat";
  adminTokenConfigured: boolean;
  previousTokenConfigured: boolean;
  loginRateLimit: { limit: number; windowSeconds: number };
}

interface AuditEvent {
  id: number;
  ts: number;
  eventType: string;
  ok: boolean;
  clientIp: string;
  userAgent: string | null;
  path: string | null;
  details: string | null;
}

const EVENT_LABELS: Record<string, string> = {
  login_success: "登录成功",
  login_failure: "登录失败",
  login_rate_limited: "登录被限流",
  logout: "退出登录",
  authorization_denied: "管理操作被拒绝",
};

export function SecurityPanel() {
  const [session, setSession] = useState<SessionState | null>(null);
  const [events, setEvents] = useState<AuditEvent[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/auth/session", { cache: "no-store", signal: controller.signal })
      .then(async (sessionResponse) => {
        const nextSession = (await sessionResponse.json()) as SessionState;
        if (nextSession.role !== "admin") return { session: nextSession, events: [] };
        const auditResponse = await fetch("/api/admin/security-audit", {
          cache: "no-store",
          signal: controller.signal,
        });
        if (!auditResponse.ok) throw new Error("无法读取安全审计记录");
        const data = (await auditResponse.json()) as { events: AuditEvent[] };
        return { session: nextSession, events: data.events };
      })
      .then((result) => {
        setSession(result.session);
        setEvents(result.events);
      })
      .catch((reason: unknown) => {
        if (reason instanceof DOMException && reason.name === "AbortError") return;
        setError(reason instanceof Error ? reason.message : "加载失败");
      });
    return () => controller.abort();
  }, []);

  const authDisabled = session?.mode === "disabled";
  const modeLabel = authDisabled
    ? "登录未启用"
    : session?.mode === "insecure_compat"
      ? "不安全兼容模式"
      : session?.role === "admin"
        ? "管理员"
        : "只读访问";
  const modeTone = authDisabled
    ? "zinc"
    : session?.mode === "insecure_compat"
      ? "red"
      : session?.role === "admin"
        ? "emerald"
        : "amber";

  return (
    <div className="space-y-6">
      <Card title="访问控制" extra={<Badge tone={modeTone}>{modeLabel}</Badge>}>
        {authDisabled ? (
          <p className="text-sm leading-relaxed text-zinc-500">
            本实例未启用登录，所有访问者均可执行管理操作。需要恢复登录时在 <span className="font-mono text-zinc-300">.env</span> 设置
            <span className="font-mono text-zinc-300"> AUTH_ENABLED=true</span> 并配置
            <span className="font-mono text-zinc-300"> ADMIN_TOKEN</span> 后重启 Web 容器。
          </p>
        ) : session ? (
          <div className="grid gap-4 text-sm sm:grid-cols-3">
            <div><div className="text-xs text-zinc-500">管理员令牌</div><div className="mt-1">{session.adminTokenConfigured ? "已配置" : "未配置，变更默认拒绝"}</div></div>
            <div><div className="text-xs text-zinc-500">旧令牌过渡</div><div className="mt-1">{session.previousTokenConfigured ? "已启用，请轮换后及时移除" : "未启用"}</div></div>
            <div><div className="text-xs text-zinc-500">登录限流</div><div className="mt-1">{session.loginRateLimit.limit} 次 / {Math.round(session.loginRateLimit.windowSeconds / 60)} 分钟 / IP</div></div>
          </div>
        ) : <p className="text-sm text-zinc-500">正在读取安全配置…</p>}
      </Card>

      <Card title="最近 100 条安全审计">
        {session?.role !== "admin" ? (
          <p className="text-sm text-amber-300">审计记录仅管理员可见，请先前往管理登录。</p>
        ) : events.length ? (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[760px] text-sm">
              <thead className="border-b border-zinc-800 text-left text-xs text-zinc-500">
                <tr><th className="py-2 pr-3">时间</th><th className="px-3 py-2">事件</th><th className="px-3 py-2">来源 IP</th><th className="px-3 py-2">路径</th><th className="py-2 pl-3">详情</th></tr>
              </thead>
              <tbody className="divide-y divide-zinc-800/70">
                {events.map((event) => (
                  <tr key={event.id}>
                    <td className="whitespace-nowrap py-3 pr-3 text-xs text-zinc-400">{new Date(event.ts * 1000).toLocaleString("zh-CN", { hour12: false })}</td>
                    <td className="px-3 py-3"><Badge tone={event.ok ? "emerald" : "red"}>{EVENT_LABELS[event.eventType] ?? event.eventType}</Badge></td>
                    <td className="px-3 py-3 font-mono text-xs text-zinc-400">{event.clientIp}</td>
                    <td className="px-3 py-3 font-mono text-xs text-zinc-400">{event.path ?? "—"}</td>
                    <td className="max-w-xs truncate py-3 pl-3 text-xs text-zinc-500" title={event.details ?? undefined}>{event.details ?? "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : <p className="text-sm text-zinc-500">暂无安全审计记录。</p>}
        {error ? <p className="mt-3 text-sm text-red-400">{error}</p> : null}
      </Card>
    </div>
  );
}
