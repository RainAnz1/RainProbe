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
  tagIds: number[];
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
  alertsEnabled: boolean;
  alertDownEnabled: boolean;
  alertSslEnabled: boolean;
  alertGfwEnabled: boolean;
  quietStartMin: number | null;
  quietEndMin: number | null;
  maintenanceUntil: number | null;
  alertEscalationEnabled: boolean;
  alertEscalationSteps: string | null;
  publicEnabled: boolean;
  publicName: string;
  enabled: boolean;
  sslMonitor: boolean;
}

function minuteToTime(value: number | null | undefined): string {
  if (value === null || value === undefined) return "";
  return `${String(Math.floor(value / 60)).padStart(2, "0")}:${String(value % 60).padStart(2, "0")}`;
}

function timeToMinute(value: string): number | null {
  if (!value) return null;
  const [hour, minute] = value.split(":").map(Number);
  return hour * 60 + minute;
}

function timestampToLocalInput(value: number | null | undefined): string {
  if (!value) return "";
  const date = new Date(value * 1000);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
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
  const [selectedTagIds, setSelectedTagIds] = useState<Set<number>>(
    new Set(initial?.tagIds ?? (initial?.tagId ? [initial.tagId] : [])),
  );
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
  const [alertsEnabled, setAlertsEnabled] = useState(initial?.alertsEnabled ?? true);
  const [alertDownEnabled, setAlertDownEnabled] = useState(initial?.alertDownEnabled ?? true);
  const [alertSslEnabled, setAlertSslEnabled] = useState(initial?.alertSslEnabled ?? true);
  const [alertGfwEnabled, setAlertGfwEnabled] = useState(initial?.alertGfwEnabled ?? true);
  const [quietStart, setQuietStart] = useState(minuteToTime(initial?.quietStartMin));
  const [quietEnd, setQuietEnd] = useState(minuteToTime(initial?.quietEndMin));
  const [maintenanceUntil, setMaintenanceUntil] = useState(
    timestampToLocalInput(initial?.maintenanceUntil),
  );
  const [alertEscalationEnabled, setAlertEscalationEnabled] = useState(
    initial?.alertEscalationEnabled ?? true,
  );
  const [alertEscalationSteps, setAlertEscalationSteps] = useState(
    initial?.alertEscalationSteps ?? "",
  );
  const [sslMonitor, setSslMonitor] = useState(initial?.sslMonitor ?? true);
  const [sslTouched, setSslTouched] = useState(initial?.sslMonitor !== undefined);
  const [publicEnabled, setPublicEnabled] = useState(initial?.publicEnabled ?? false);
  const [publicName, setPublicName] = useState(initial?.publicName ?? "");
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
          tagIds: [...selectedTagIds],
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
          alertsEnabled,
          alertDownEnabled,
          alertSslEnabled,
          alertGfwEnabled,
          quietStartMin: timeToMinute(quietStart),
          quietEndMin: timeToMinute(quietEnd),
          maintenanceUntil: maintenanceUntil
            ? Math.floor(new Date(maintenanceUntil).getTime() / 1000)
            : null,
          alertEscalationEnabled,
          alertEscalationSteps: alertEscalationSteps.trim() || null,
          publicEnabled,
          publicName,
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
            <label className="label">
              标签（可多选）
            </label>
            <Link href="/tags" className="text-xs text-sky-400 hover:text-sky-300">
              管理标签
            </Link>
          </div>
          <div className="mt-1 flex flex-wrap gap-1.5">
            {tags.length === 0 ? (
              <span className="text-xs text-zinc-500">暂无标签</span>
            ) : (
              tags.map((tag) => (
                <button
                  key={tag.id}
                  type="button"
                  onClick={() => {
                    setSelectedTagIds((prev) => {
                      const next = new Set(prev);
                      if (next.has(tag.id)) next.delete(tag.id);
                      else next.add(tag.id);
                      return next;
                    });
                  }}
                  className={`rounded-md border px-2 py-0.5 text-xs transition-colors ${
                    selectedTagIds.has(tag.id)
                      ? "border-emerald-600 bg-emerald-900/40 text-emerald-300"
                      : "border-zinc-700 bg-zinc-800/60 text-zinc-400 hover:text-zinc-200"
                  }`}
                >
                  {tag.name}
                </button>
              ))
            )}
          </div>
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

      <div className="space-y-4 rounded-lg border border-zinc-800 bg-zinc-950/40 p-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-sm font-medium text-zinc-200">目标告警规则</h2>
            <p className="mt-1 text-xs text-zinc-500">维护和静默期间仍执行探测、保存结果并生成事件，只抑制通知。</p>
          </div>
          <label className="flex items-center gap-2 text-sm text-zinc-300">
            <input
              type="checkbox"
              checked={alertsEnabled}
              onChange={(e) => setAlertsEnabled(e.target.checked)}
              className="size-4 accent-emerald-500"
            />
            启用告警
          </label>
        </div>

        <div className="grid gap-2 sm:grid-cols-3">
          <label className="flex items-center gap-2 text-sm text-zinc-300">
            <input type="checkbox" checked={alertDownEnabled} disabled={!alertsEnabled} onChange={(e) => setAlertDownEnabled(e.target.checked)} className="size-4 accent-emerald-500" />
            宕机与恢复
          </label>
          <label className="flex items-center gap-2 text-sm text-zinc-300">
            <input type="checkbox" checked={alertSslEnabled} disabled={!alertsEnabled} onChange={(e) => setAlertSslEnabled(e.target.checked)} className="size-4 accent-emerald-500" />
            SSL 证书
          </label>
          <label className="flex items-center gap-2 text-sm text-zinc-300">
            <input type="checkbox" checked={alertGfwEnabled} disabled={!alertsEnabled} onChange={(e) => setAlertGfwEnabled(e.target.checked)} className="size-4 accent-emerald-500" />
            被墙辅助检查
          </label>
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label className="label" htmlFor="tf-quiet-start">每日静默开始（可选）</label>
            <input id="tf-quiet-start" className="input font-mono" type="time" value={quietStart} disabled={!alertsEnabled} onChange={(e) => setQuietStart(e.target.value)} />
          </div>
          <div>
            <label className="label" htmlFor="tf-quiet-end">每日静默结束（可选）</label>
            <input id="tf-quiet-end" className="input font-mono" type="time" value={quietEnd} disabled={!alertsEnabled} onChange={(e) => setQuietEnd(e.target.value)} />
          </div>
        </div>
        <p className="text-xs text-zinc-600">按部署时区计算，允许跨午夜；不需要静默时请同时清空两个时间。</p>

        <div>
          <label className="label" htmlFor="tf-maintenance-until">维护窗口结束时间（可选）</label>
          <input id="tf-maintenance-until" className="input font-mono" type="datetime-local" value={maintenanceUntil} disabled={!alertsEnabled} onChange={(e) => setMaintenanceUntil(e.target.value)} />
          <p className="mt-1 text-xs text-zinc-600">到期后自动恢复告警；清空表示当前没有维护窗口。</p>
        </div>

        <div className="border-t border-zinc-800 pt-4">
          <label className="flex items-center gap-2 text-sm text-zinc-300">
            <input
              type="checkbox"
              checked={alertEscalationEnabled}
              disabled={!alertsEnabled}
              onChange={(e) => setAlertEscalationEnabled(e.target.checked)}
              className="size-4 accent-emerald-500"
            />
            启用持续故障升级通知
          </label>
          <div className="mt-3">
            <label className="label" htmlFor="tf-escalation-steps">升级阶梯（分钟，可选）</label>
            <input
              id="tf-escalation-steps"
              className="input font-mono"
              type="text"
              inputMode="numeric"
              placeholder="留空则使用全局默认"
              value={alertEscalationSteps}
              disabled={!alertsEnabled || !alertEscalationEnabled}
              onChange={(e) => setAlertEscalationSteps(e.target.value)}
            />
            <p className="mt-1 text-xs text-zinc-600">
              逗号分隔、严格递增，最多 5 级，例如 <span className="font-mono">30,120,360</span>。故障持续跨过某一级时，向全部已配置渠道发送一次升级通知；维护窗口和静默时段同样会抑制升级通知。
            </p>
          </div>
        </div>
      </div>

      <div className="space-y-3 rounded-lg border border-zinc-800 bg-zinc-950/40 p-4">
        <div>
          <h2 className="text-sm font-medium text-zinc-200">公开状态页</h2>
          <p className="mt-1 text-xs text-zinc-500">
            状态页对组织外访问者开放，只展示名称、状态和可用率，不会暴露主机、端口或探测错误原文。
          </p>
        </div>
        <label className="flex items-center gap-2.5 text-sm text-zinc-300">
          <input
            type="checkbox"
            checked={publicEnabled}
            onChange={(e) => setPublicEnabled(e.target.checked)}
            className="size-4 accent-emerald-500"
          />
          在公开状态页展示
        </label>
        <div>
          <label className="label" htmlFor="tf-public-name">
            对外名称（可选）
          </label>
          <input
            id="tf-public-name"
            className="input"
            value={publicName}
            disabled={!publicEnabled}
            onChange={(e) => setPublicName(e.target.value)}
            placeholder="留空则使用上方名称"
            maxLength={64}
          />
          <p className="mt-1 text-xs text-zinc-600">
            用于隐藏内部命名，例如把「香港 VPS-03」对外显示为「亚太节点」。
          </p>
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
