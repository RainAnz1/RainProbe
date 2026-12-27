"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { httpSchemeForPort, parseTargetAddress, suggestSslMonitor, validHostHeader } from "@/lib/target-address";
import { maintenanceInput, maintenanceTimestamp } from "@/lib/format";

export interface TargetFormValues {
  settingsRevision: number;
  name: string;
  host: string;
  port: number;
  groupName: string;
  tagId: number | null;
  tags: { id: number; name: string }[];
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

export function TargetForm({
  targetId,
  initial,
  quietTimeZone,
  escalationDefaults,
}: {
  targetId?: number;
  initial?: Partial<TargetFormValues>;
  quietTimeZone: string;
  escalationDefaults: number[];
}) {
  const router = useRouter();
  const [settingsRevision] = useState(initial?.settingsRevision);
  const [name, setName] = useState(initial?.name ?? "");
  const [host, setHost] = useState(initial?.host ?? "");
  const [port, setPort] = useState(String(initial?.port ?? 443));
  const [selectedTags, setSelectedTags] = useState(() =>
    new Map((initial?.tags ?? []).map((tag) => [tag.id, tag.name] as const)));
  const [versionConflict, setVersionConflict] = useState(false);
  const [tags, setTags] = useState<Array<{ id: number; name: string }> | null>(null);
  const [tagError, setTagError] = useState(false);
  const [tagReload, setTagReload] = useState(0);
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
    maintenanceInput(initial?.maintenanceUntil),
  );
  const [alertEscalationEnabled, setAlertEscalationEnabled] = useState(
    initial?.alertEscalationEnabled ?? true,
  );
  const [alertEscalationSteps, setAlertEscalationSteps] = useState(
    initial?.alertEscalationSteps ?? "",
  );
  // 已保存的配置和手动选择优先。新建 HTTP 目标时默认跟随实际请求协议。
  const [sslOverride, setSslOverride] = useState(initial?.sslMonitor);
  const autoScheme = httpSchemeForPort(Number(port));
  const sslMonitor = sslOverride ?? suggestSslMonitor(checkMethod, Number(port), httpScheme);
  const [enabled, setEnabled] = useState(initial?.enabled ?? true);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [savedId, setSavedId] = useState<number | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/tags", { cache: "no-store", signal: controller.signal })
      .then((response) => {
        if (!response.ok) throw new Error();
        return response.json();
      })
      .then(({ tags: nextTags }: { tags: unknown }) => {
        if (!Array.isArray(nextTags) || !nextTags.every((tag) =>
          Number.isSafeInteger(tag?.id) && tag.id > 0 && typeof tag.name === "string"
        )) throw new Error();
        if (!controller.signal.aborted) {
          setTags(nextTags);
          setTagError(false);
        }
      })
      .catch(() => { if (!controller.signal.aborted) setTagError(true); });
    return () => controller.abort();
  }, [tagReload]);

  const availableSelection = [...selectedTags].filter(([id, name]) =>
    !tags || tags.some((tag) => tag.id === id && tag.name === name));
  const changedTagCount = selectedTags.size - availableSelection.length;
  const staleTarget = versionConflict || initial?.settingsRevision !== settingsRevision;
  const normalizedHost = host.trim().replace(/^\[|\]$/g, "");
  const address = parseTargetAddress(host);
  function applyAddress() {
    if (!address || "error" in address) return;
    setHost(address.host);
    setPort(String(address.port));
    if (address.scheme) {
      setCheckMethod("http");
      setHttpScheme(address.scheme);
      setHttpPath(address.path);
    }
    setError(null);
  }

  const invalidHeader = (checkMethod === "http" || sslMonitor) && !validHostHeader(httpHostHeader.trim());
  const hostHeaderField = (
    <div>
      <label className="label" htmlFor="tf-http-host">
        {checkMethod === "http" ? "Host 请求头（可选）" : "证书校验域名（可选）"}
      </label>
      <input
        id="tf-http-host"
        className="input font-mono"
        value={httpHostHeader}
        aria-invalid={invalidHeader}
        onChange={(e) => setHttpHostHeader(e.target.value)}
        placeholder="app.example.com"
        maxLength={255}
      />
      {invalidHeader ? (
        <p className="mt-1 text-xs text-amber-400">请填主机名或 [IPv6]，可带端口。请移除协议、路径和账号。</p>
      ) : sslMonitor && (
        <p className="mt-1 text-xs text-zinc-400">
          HTTP Host 与证书校验共用此处的域名。留空时使用目标主机。
        </p>
      )}
    </div>
  );

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (saving || savedId || changedTagCount || staleTarget) return;
    if (address || invalidHeader) {
      document.getElementById(address ? "tf-host" : "tf-http-host")?.focus();
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const res = await fetch(targetId ? `/api/targets/${targetId}` : "/api/targets", {
        method: targetId ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          settingsRevision,
          name,
          host,
          port: Number(port),
          tagIds: [...selectedTags.keys()],
          expectedTagNames: [...selectedTags.values()],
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
          maintenanceUntil: maintenanceTimestamp(maintenanceUntil, initial?.maintenanceUntil),
          alertEscalationEnabled,
          alertEscalationSteps: alertEscalationSteps.trim() || null,
          enabled,
          sslMonitor,
        }),
      });
      const data = (await res.json()) as { id?: number; error?: string; code?: string };
      if (!res.ok) {
        if (data.code === "STALE_TARGET") setVersionConflict(true);
        if (data.code === "STALE_TAG") setTagReload((n) => n + 1);
        setError(res.status === 401 ? "需要管理员权限，请重新登录。" : (data.error ?? "保存失败"));
        return;
      }
      const id = targetId ?? data.id;
      if (!id || !Number.isSafeInteger(id) || id < 1) throw new Error();
      setSavedId(id);
      router.replace(`/targets/${id}`);
      router.refresh();
    } catch {
      setError(targetId ? "网络错误，请重试" : "无法确认是否已创建，请先核对目标列表，避免重复添加。");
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
            placeholder="域名、IPv4、IPv6 或粘贴完整网址"
            aria-describedby={address ? "tf-address-hint" : undefined}
            autoCapitalize="none"
            spellCheck={false}
            required
          />
          {address && (
            <div id="tf-address-hint" className="mt-1 text-xs text-amber-400">
              {"error" in address ? address.error : (
                <>
                  <button className="mr-2 py-1 text-sky-400 underline" type="button" onClick={applyAddress}>
                    {address.scheme ? "按网址填写" : "拆分主机与端口"}
                  </button>
                  {address.scheme
                    ? `使用 ${address.scheme.toUpperCase()} 探测，填入端口 ${address.port} 和请求路径。`
                    : `使用端口 ${address.port}，保留检测方式。`}
                  {address.scheme && address.path.includes("?") && "查询参数会一并保存，请移除敏感信息。"}
                </>
              )}
            </div>
          )}
          {initial?.host && normalizedHost && normalizedHost.toLowerCase() !== initial.host.toLowerCase() && (
            <p className="mt-2 text-xs text-amber-400">
              更换主机后会结束旧事件并重新探测。历史记录保留，新地址默认不公开。
              {httpHostHeader.trim() && (checkMethod === "http" || sslMonitor) && "请核对保留的自定义域名。"}
            </p>
          )}
        </div>
        <div>
          <label className="label" htmlFor="tf-port">
            {checkMethod === "icmp" ? "端口（仅 SSL 使用）" : "端口"}
          </label>
          <input
            id="tf-port"
            className="input font-mono"
            value={port}
            onChange={(e) => setPort(e.target.value)}
            inputMode="numeric"
            type="number"
            min={1}
            max={65535}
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
            <span className="label">标签（已选 {selectedTags.size}/20）</span>
            <div className="flex gap-3 text-xs text-sky-400">
              <button type="button" onClick={() => setTagReload((n) => n + 1)}>刷新标签</button>
              <Link href="/tags" target="_blank" rel="noopener noreferrer">管理标签 ↗</Link>
            </div>
          </div>
          {tagError && <p role="alert" className="text-xs text-amber-400">标签读取失败，已保留原选择。请刷新标签。</p>}
          {changedTagCount > 0 && (
            <p role="alert" className="text-xs text-amber-400">
              已选标签中有 {changedTagCount} 个已改名或删除。{" "}
              <button type="button" className="text-sky-400 hover:underline"
                onClick={() => setSelectedTags(new Map(availableSelection))}>
                移除失效标签
              </button>
            </p>
          )}
          <div className="mt-1 flex flex-wrap gap-1.5">
            {!tags ? (
              !tagError && <span className="text-xs text-zinc-500">正在读取标签…</span>
            ) : tags.length === 0 ? (
              <span className="text-xs text-zinc-500">暂无标签</span>
            ) : (
              tags.map((tag) => (
                <button
                  key={tag.id}
                  type="button"
                  aria-pressed={selectedTags.get(tag.id) === tag.name}
                  disabled={selectedTags.size >= 20 && !selectedTags.has(tag.id)}
                  onClick={() => {
                    setSelectedTags((prev) => {
                      const next = new Map(prev);
                      if (next.get(tag.id) === tag.name) next.delete(tag.id);
                      else next.set(tag.id, tag.name);
                      return next;
                    });
                  }}
                  className={`rounded-md border px-2 py-0.5 text-xs transition-colors disabled:opacity-50 ${
                    selectedTags.get(tag.id) === tag.name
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
                <option value="auto">自动（{autoScheme.toUpperCase()}）</option>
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
            {hostHeaderField}
          </div>
        </div>
      ) : null}

      <details className="rounded-lg border border-zinc-800 p-4">
        <summary className="cursor-pointer font-medium">探测参数 <span className="text-xs text-zinc-400">{timeoutMs} ms · 重试 {retries} 次 · 恢复阈值 {recoveryThreshold} 次</span></summary>
      <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-3">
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
            step={1}
            required
          />
          {checkMethod === "icmp" && <p className="mt-1 text-xs text-zinc-400">Ping 等待时间向上取整到秒。</p>}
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

      </details>
      <details className="rounded-lg border border-zinc-800 p-4">
        <summary className="cursor-pointer font-medium">告警规则{" "}
          <span className="text-xs text-zinc-400">
            {alertsEnabled ? [
              alertDownEnabled && "连接", alertSslEnabled && sslMonitor && "证书", alertGfwEnabled && "可达性",
              quietStart && quietEnd && `每日静默 ${quietStart}–${quietEnd}（${quietTimeZone}）`,
              maintenanceUntil && `维护至 ${maintenanceUntil.replace("T", " ")}（北京时间）`,
              alertEscalationEnabled && alertEscalationSteps && `升级 ${alertEscalationSteps} 分钟`,
            ].filter(Boolean).join(" · ") || "无启用类型" : "已关闭"}
          </span>
        </summary>
      <div className="mt-4 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <p className="mt-1 text-xs text-zinc-500">维护和静默期间仍执行探测、保存结果并生成事件，只抑制通知。</p>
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
            探测异常与恢复
          </label>
          <label className="flex items-center gap-2 text-sm text-zinc-300">
            <input type="checkbox" checked={sslMonitor && alertSslEnabled} disabled={!alertsEnabled || !sslMonitor} onChange={(e) => setAlertSslEnabled(e.target.checked)} className="size-4 accent-emerald-500" />
            {sslMonitor ? "SSL 证书" : "证书监控未开启"}
          </label>
          <label className="flex items-center gap-2 text-sm text-zinc-300">
            <input type="checkbox" checked={alertGfwEnabled} disabled={!alertsEnabled} onChange={(e) => setAlertGfwEnabled(e.target.checked)} className="size-4 accent-emerald-500" />
            辅助可达性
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
        <p className="text-xs text-zinc-400">每日静默按部署时区 {quietTimeZone} 计算，可跨午夜。清空两个时间即可关闭。</p>

        <div>
          <label className="label" htmlFor="tf-maintenance-until">维护截止时间（北京时间，可选）</label>
          <input id="tf-maintenance-until" className="input font-mono" type="datetime-local"
            min="1970-01-01T08:00" max="2100-01-01T08:00" value={maintenanceUntil} disabled={!alertsEnabled} onChange={(e) => setMaintenanceUntil(e.target.value)} />
          <p className="mt-1 text-xs text-zinc-400">到期后自动恢复告警。清空可取消维护。</p>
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
              placeholder={escalationDefaults.length ? `留空使用 ${escalationDefaults.join(",")}` : "留空不升级"}
              value={alertEscalationSteps}
              disabled={!alertsEnabled || !alertEscalationEnabled}
              onChange={(e) => setAlertEscalationSteps(e.target.value)}
            />
            <p className="mt-1 text-xs text-zinc-400">
              {escalationDefaults.length ? `默认在故障持续 ${escalationDefaults.join("、")} 分钟时升级。` : "默认不升级。"}
              可填入本目标的阶梯，按递增顺序用逗号分隔，最多 5 级。维护和静默期间暂停通知。
            </p>
          </div>
        </div>
      </div>

      </details>
      <div className="space-y-2.5">
        <label className="flex items-center gap-2.5 text-sm text-zinc-300">
          <input
            type="checkbox"
            checked={sslMonitor}
            onChange={(e) => setSslOverride(e.target.checked)}
            className="size-4 accent-emerald-500"
          />
          监控 SSL 证书（适用于 TLS 端口，新目标在下一轮 5 分钟扫描时首检）
        </label>
        {checkMethod !== "http" && sslMonitor && hostHeaderField}
        <label className="flex items-center gap-2.5 text-sm text-zinc-300">
          <input
            type="checkbox"
            checked={enabled}
            onChange={(e) => setEnabled(e.target.checked)}
            className="size-4 accent-emerald-500"
          />
          启用该监控目标
        </label>
        {initial?.enabled && !enabled && (
          <p className="text-xs text-amber-400">
            保存后将停止自动探测，在公开页隐藏此目标，并结束进行中的事件，不发送恢复通知。
          </p>
        )}
      </div>

      {staleTarget && targetId ? (
        <p role="alert" className="text-sm text-amber-400">
          目标设置已在其他页面变更。本页保留你的草稿，请对照最新配置后在新窗口保存。{" "}
          <Link href={`/targets/${targetId}/edit`} target="_blank" rel="noopener noreferrer"
            className="text-sky-400 hover:underline">打开最新编辑页 ↗</Link>
        </p>
      ) : error && (
        <p role="alert" className="text-sm text-red-400">
          {error}{" "}
          <Link href={targetId ? `/targets/${targetId}` : "/"} target="_blank" rel="noopener noreferrer"
            className="text-sky-400 hover:underline">
            {targetId ? "核对目标配置" : "查看目标列表"} ↗
          </Link>
        </p>
      )}

      <button type="submit" disabled={saving || savedId !== null || changedTagCount > 0 || staleTarget} className="btn btn-primary w-full">
        {savedId ? "已保存，正在打开目标…" : saving ? "保存中…" : staleTarget ? "当前配置已过期"
          : changedTagCount ? "请先核对已变更的标签" : targetId ? "保存修改" : "添加监控"}
      </button>
    </form>
  );
}
