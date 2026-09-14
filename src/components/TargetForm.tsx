"use client";

import { useState } from "react";
import { useEffect } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";

export interface TargetFormValues {
  name: string;
  host: string;
  port: number;
  groupName: string;
  tagId: number | null;
  checkMethod: "tcp" | "icmp" | "http";
  httpScheme: "auto" | "http" | "https";
  httpPath: string;
  httpMethod: "GET" | "HEAD";
  httpHostHeader: string;
  expectedStatusMin: number;
  expectedStatusMax: number;
  timeoutMs: number;
  retries: number;
  recoveryThreshold: number;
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
  const [tagId, setTagId] = useState(initial?.tagId ? String(initial.tagId) : "");
  const [tags, setTags] = useState<Array<{ id: number; name: string }>>([]);
  const [checkMethod, setCheckMethod] = useState<TargetFormValues["checkMethod"]>(
    initial?.checkMethod ?? "tcp",
  );
  const [httpScheme, setHttpScheme] = useState<TargetFormValues["httpScheme"]>(
    initial?.httpScheme ?? "auto",
  );
  const [httpPath, setHttpPath] = useState(initial?.httpPath ?? "/");
  const [httpMethod, setHttpMethod] = useState<TargetFormValues["httpMethod"]>(
    initial?.httpMethod ?? "GET",
  );
  const [httpHostHeader, setHttpHostHeader] = useState(initial?.httpHostHeader ?? "");
  const [expectedStatusMin, setExpectedStatusMin] = useState(
    String(initial?.expectedStatusMin ?? 200),
  );
  const [expectedStatusMax, setExpectedStatusMax] = useState(
    String(initial?.expectedStatusMax ?? 399),
  );
  const [timeoutMs, setTimeoutMs] = useState(String(initial?.timeoutMs ?? 3000));
  const [retries, setRetries] = useState(String(initial?.retries ?? 0));
  const [recoveryThreshold, setRecoveryThreshold] = useState(
    String(initial?.recoveryThreshold ?? 1),
  );
  const [sslMonitor, setSslMonitor] = useState(initial?.sslMonitor ?? true);
  const [sslTouched, setSslTouched] = useState(initial?.sslMonitor !== undefined);
  const [enabled, setEnabled] = useState(initial?.enabled ?? true);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    fetch("/api/tags", { cache: "no-store" })
      .then((response) => response.json())
      .then((data: { tags?: Array<{ id: number; name: string }> }) => setTags(data.tags ?? []))
      .catch(() => setTags([]));
  }, []);

  /** 用户未手动改过 SSL 复选框时，跟随端口自动给默认值（仅 443/8443 默认开启） */
  function onPortChange(v: string) {
    setPort(v);
    if (!sslTouched) setSslMonitor(Number(v) === 443 || Number(v) === 8443);
  }

  const normalizedHost = host.trim().replace(/^\[|\]$/g, "");
  const hostHint = normalizedHost.includes(":")
    ? "识别为 IPv6（支持裸地址或 [IPv6]）"
    : /^[0-9.]+$/.test(normalizedHost)
      ? "识别为 IPv4"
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
          tagId: tagId ? Number(tagId) : null,
          checkMethod,
          httpScheme,
          httpPath,
          httpMethod,
          httpHostHeader,
          expectedStatusMin: Number(expectedStatusMin),
          expectedStatusMax: Number(expectedStatusMax),
          timeoutMs: Number(timeoutMs),
          retries: Number(retries),
          recoveryThreshold: Number(recoveryThreshold),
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
            placeholder="example.com / 1.2.3.4 / 2001:db8::1"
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
            <option value="http">HTTP 请求（协议、路径和状态码可配置）</option>
          </select>
        </div>
        <div>
          <div className="flex items-center justify-between gap-2">
            <label className="label" htmlFor="tf-tag">
              标签（可选）
            </label>
            <Link href="/tags" className="text-xs text-sky-400 hover:text-sky-300">
              管理标签
            </Link>
          </div>
          <select id="tf-tag" className="input" value={tagId} onChange={(e) => setTagId(e.target.value)}>
            <option value="">无标签</option>
            {tags.map((tag) => (
              <option key={tag.id} value={tag.id}>
                {tag.name}
              </option>
            ))}
          </select>
        </div>
      </div>

      {checkMethod === "http" ? (
        <div className="space-y-4 rounded-lg border border-zinc-800 bg-zinc-950/40 p-4">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <div>
              <label className="label" htmlFor="tf-http-scheme">
                HTTP 协议
              </label>
              <select
                id="tf-http-scheme"
                className="input"
                value={httpScheme}
                onChange={(e) => setHttpScheme(e.target.value as TargetFormValues["httpScheme"])}
              >
                <option value="auto">自动（按端口）</option>
                <option value="http">HTTP</option>
                <option value="https">HTTPS</option>
              </select>
            </div>
            <div>
              <label className="label" htmlFor="tf-http-method">
                请求方法
              </label>
              <select
                id="tf-http-method"
                className="input"
                value={httpMethod}
                onChange={(e) => setHttpMethod(e.target.value as TargetFormValues["httpMethod"])}
              >
                <option value="GET">GET</option>
                <option value="HEAD">HEAD</option>
              </select>
            </div>
            <div>
              <label className="label" htmlFor="tf-http-path">
                请求路径
              </label>
              <input
                id="tf-http-path"
                className="input font-mono"
                value={httpPath}
                onChange={(e) => setHttpPath(e.target.value)}
                placeholder="/health"
                maxLength={512}
                required
              />
            </div>
          </div>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <div>
              <label className="label" htmlFor="tf-http-status-min">
                最小状态码
              </label>
              <input
                id="tf-http-status-min"
                className="input font-mono"
                value={expectedStatusMin}
                onChange={(e) => setExpectedStatusMin(e.target.value)}
                type="number"
                min={100}
                max={599}
                required
              />
            </div>
            <div>
              <label className="label" htmlFor="tf-http-status-max">
                最大状态码
              </label>
              <input
                id="tf-http-status-max"
                className="input font-mono"
                value={expectedStatusMax}
                onChange={(e) => setExpectedStatusMax(e.target.value)}
                type="number"
                min={100}
                max={599}
                required
              />
            </div>
            <div>
              <label className="label" htmlFor="tf-http-host">
                Host 请求头（可选）
              </label>
              <input
                id="tf-http-host"
                className="input font-mono"
                value={httpHostHeader}
                onChange={(e) => setHttpHostHeader(e.target.value)}
                placeholder="app.example.com"
                maxLength={255}
              />
            </div>
          </div>
        </div>
      ) : null}

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <div>
          <label className="label" htmlFor="tf-timeout">
            单次超时（毫秒）
          </label>
          <input
            id="tf-timeout"
            className="input font-mono"
            value={timeoutMs}
            onChange={(e) => setTimeoutMs(e.target.value)}
            type="number"
            min={500}
            max={30000}
            step={100}
            required
          />
        </div>
        <div>
          <label className="label" htmlFor="tf-retries">
            失败重试次数
          </label>
          <select
            id="tf-retries"
            className="input"
            value={retries}
            onChange={(e) => setRetries(e.target.value)}
          >
            <option value="0">不重试</option>
            <option value="1">1 次</option>
            <option value="2">2 次</option>
            <option value="3">3 次</option>
          </select>
        </div>
        <div>
          <label className="label" htmlFor="tf-recovery-threshold">
            连续成功恢复阈值
          </label>
          <input
            id="tf-recovery-threshold"
            className="input font-mono"
            value={recoveryThreshold}
            onChange={(e) => setRecoveryThreshold(e.target.value)}
            type="number"
            min={1}
            max={10}
            required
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
