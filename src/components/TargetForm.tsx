"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

export interface TargetFormValues {
  name: string;
  host: string;
  port: number;
  groupName: string;
  checkMethod: "tcp" | "icmp" | "http";
  enabled: boolean;
  sslMonitor: boolean;
}

export function TargetForm({
  targetId,
  initial,
}: {
  targetId?: number;
  initial?: Partial<TargetFormValues>;
}) {
  const router = useRouter();
  const [name, setName] = useState(initial?.name ?? "");
  const [host, setHost] = useState(initial?.host ?? "");
  const [port, setPort] = useState(String(initial?.port ?? 443));
  const [groupName, setGroupName] = useState(initial?.groupName ?? "");
  const [checkMethod, setCheckMethod] = useState<TargetFormValues["checkMethod"]>(
    initial?.checkMethod ?? "tcp",
  );
  const [sslMonitor, setSslMonitor] = useState(initial?.sslMonitor ?? true);
  const [sslTouched, setSslTouched] = useState(initial?.sslMonitor !== undefined);
  const [enabled, setEnabled] = useState(initial?.enabled ?? true);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  /** 用户未手动改过 SSL 复选框时，跟随端口自动给默认值（仅 443/8443 默认开启） */
  function onPortChange(v: string) {
    setPort(v);
    if (!sslTouched) setSslMonitor(Number(v) === 443 || Number(v) === 8443);
  }

  const hostHint = /^[0-9.]+$/.test(host.trim())
    ? "识别为 IP"
    : host.trim()
      ? "识别为域名"
      : null;

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError(null);
    try {
      const res = await fetch(targetId ? `/api/targets/${targetId}` : "/api/targets", {
        method: targetId ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name,
          host,
          port: Number(port),
          groupName,
          checkMethod,
          enabled,
          sslMonitor,
        }),
      });
      const data = (await res.json()) as { id?: number; error?: string };
      if (!res.ok) {
        setError(res.status === 401 ? "需要管理授权：请先在 /login 页输入 ADMIN_TOKEN" : (data.error ?? "保存失败"));
        return;
      }
      router.push(targetId ? `/targets/${targetId}` : `/targets/${data.id}`);
      router.refresh();
    } catch {
      setError("网络错误，请重试");
    } finally {
      setSaving(false);
    }
  }

  return (
    <form onSubmit={onSubmit} className="card space-y-4">
      <div>
        <label className="label" htmlFor="tf-name">
          名称
        </label>
        <input
          id="tf-name"
          className="input"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="例如：香港 VPS"
          required
          maxLength={64}
        />
      </div>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <div className="sm:col-span-2">
          <label className="label" htmlFor="tf-host">
            主机（域名或 IP）
          </label>
          <input
            id="tf-host"
            className="input font-mono"
            value={host}
            onChange={(e) => setHost(e.target.value)}
            placeholder="example.com / 1.2.3.4"
            required
          />
          {hostHint ? <p className="mt-1 text-xs text-zinc-500">{hostHint}</p> : null}
        </div>
        <div>
          <label className="label" htmlFor="tf-port">
            端口
          </label>
          <input
            id="tf-port"
            className="input font-mono"
            value={port}
            onChange={(e) => onPortChange(e.target.value)}
            inputMode="numeric"
            required
          />
        </div>
      </div>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div>
          <label className="label" htmlFor="tf-method">
            检测方式
          </label>
          <select
            id="tf-method"
            className="input"
            value={checkMethod}
            onChange={(e) => setCheckMethod(e.target.value as TargetFormValues["checkMethod"])}
          >
            <option value="tcp">TCP 端口探测（默认）</option>
            <option value="icmp">ICMP Ping（容器需支持 ping）</option>
            <option value="http">HTTP 请求（443/8443/9443 端口走 HTTPS）</option>
          </select>
        </div>
        <div>
          <label className="label" htmlFor="tf-group">
            分组（可选）
          </label>
          <input
            id="tf-group"
            className="input"
            value={groupName}
            onChange={(e) => setGroupName(e.target.value)}
            placeholder="例如：生产环境"
            maxLength={32}
          />
        </div>
      </div>

      <div className="space-y-2.5">
        <label className="flex items-center gap-2.5 text-sm text-zinc-300">
          <input
            type="checkbox"
            checked={sslMonitor}
            onChange={(e) => {
              setSslMonitor(e.target.checked);
              setSslTouched(true);
            }}
            className="size-4 accent-emerald-500"
          />
          监控 SSL 证书（每日检查 host:port 的证书到期时间，仅对 443/8443 等 TLS 端口有意义）
        </label>
        <label className="flex items-center gap-2.5 text-sm text-zinc-300">
          <input
            type="checkbox"
            checked={enabled}
            onChange={(e) => setEnabled(e.target.checked)}
            className="size-4 accent-emerald-500"
          />
          启用该监控目标
        </label>
      </div>

      {error ? <p className="text-sm text-red-400">{error}</p> : null}

      <button type="submit" disabled={saving} className="btn btn-primary w-full">
        {saving ? "保存中…" : targetId ? "保存修改" : "添加监控"}
      </button>
    </form>
  );
}
