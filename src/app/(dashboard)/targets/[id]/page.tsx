import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { AutoRefresh } from "@/components/AutoRefresh";
import { DeleteTargetButton } from "@/components/DeleteTargetButton";
import { CheckNowButton } from "@/components/CheckNowButton";
import { LatencyChart } from "@/components/LatencyChart";
import { Badge, Card, StatusBadge } from "@/components/ui";
import { db, schema } from "@/lib/db";
import { isMinuteInQuietHours, minuteOfDay, quietHoursTimeZone } from "@/lib/alert-rules";
import { formatProbeAddress, httpSchemeForPort } from "@/lib/target-address";
import { formatDateTime, formatDuration, formatLatency } from "@/lib/format";
import { readProbeSettings } from "@/lib/probe-settings";
import { parsePositiveId } from "@/lib/validate";
import {
  getRecentLocalProbes,
  LOCAL_PROBE_NODE_ID,
  getTargetById,
  probeSnapshot,
} from "@/lib/queries";
import { getTargetTags } from "@/lib/tags";
import { and, desc, eq, isNull, lte } from "drizzle-orm";
import { GFW_VERDICT_LABEL, type GfwItem, type GfwVerdict } from "@/lib/probes/classify";
import {
  classifyProbeError,
  PROBE_ERROR_LABELS,
  type ProbeErrorKind,
} from "@/lib/probes/probe-error";
import {
  hostnameFromHostHeader,
  SSL_STATUS_LABELS,
  type SslChainItem,
  type SslStatus,
} from "@/lib/probes/ssl";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "监控详情" };

function parseEvidence(raw: string | null): GfwItem[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as GfwItem[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function parseJsonArray<T>(raw: string | null): T[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as T[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function minuteText(value: number | null): string {
  if (value === null) return "";
  return `${String(Math.floor(value / 60)).padStart(2, "0")}:${String(value % 60).padStart(2, "0")}`;
}

export default async function TargetDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const id = parsePositiveId((await params).id);
  if (id === null) notFound();
  const target = await getTargetById(id);
  if (!target) notFound();
  const targetTags = await getTargetTags(id);
  // eslint-disable-next-line react-hooks/purity -- Server Component, Date.now() is safe
  const now = Math.floor(Date.now() / 1000);
  const recent = await getRecentLocalProbes(target, Math.max(10, target.recoveryThreshold), now);
  const [lastSsl] = await db
    .select()
    .from(schema.sslChecks)
    .where(and(eq(schema.sslChecks.targetId, id), eq(schema.sslChecks.revision, target.sslRevision), lte(schema.sslChecks.ts, now)))
    .orderBy(desc(schema.sslChecks.ts), desc(schema.sslChecks.id))
    .limit(1);
  const [lastGfw] = await db
    .select()
    .from(schema.gfwChecks)
    .where(and(
      eq(schema.gfwChecks.targetId, id),
      eq(schema.gfwChecks.revision, target.gfwRevision),
      eq(schema.gfwChecks.nodeId, LOCAL_PROBE_NODE_ID),
      lte(schema.gfwChecks.ts, now),
    ))
    .orderBy(desc(schema.gfwChecks.ts), desc(schema.gfwChecks.id))
    .limit(1);
  const incidentRows = await db
    .select()
    .from(schema.incidents)
    .where(eq(schema.incidents.targetId, id))
    .orderBy(desc(schema.incidents.startedAt), desc(schema.incidents.id))
    .limit(10);
  const [openDownIncidentRow] = await db
    .select({ id: schema.incidents.id, startedAt: schema.incidents.startedAt, summary: schema.incidents.summary })
    .from(schema.incidents)
    .where(
      and(
        eq(schema.incidents.targetId, id),
        eq(schema.incidents.kind, "down"),
        isNull(schema.incidents.resolvedAt),
      ),
    )
    .limit(1);
  const { intervalMinutes } = readProbeSettings();
  const { monitoringStatus, recoveryCount } = probeSnapshot(recent, {
    recoveryThreshold: target.recoveryThreshold,
    hasOpenDownIncident: Boolean(openDownIncidentRow),
    now,
    intervalMinutes,
  });
  const status = target.enabled ? monitoringStatus : "disabled";
  const latest = recent[0];
  let incidentDetail = openDownIncidentRow ? `首次异常记录为「${openDownIncidentRow.summary}」` : "";
  if (status === "recovering") {
    incidentDetail = recoveryCount === target.recoveryThreshold
      ? "已达到连续成功阈值，等待后台确认并关闭事件。"
      : `已连续 ${recoveryCount}/${target.recoveryThreshold} 次无需重试即连通，达到阈值后关闭事件。`;
  } else if (status === "degraded") {
    incidentDetail = `上次探测重试 ${latest.retryCount} 次后才连通。`;
  } else if (status === "down" && latest.error) {
    incidentDetail = latest.error;
  }

  const sslDaysLeft = lastSsl?.daysLeft ?? null;
  const sslStatus = (lastSsl?.status ?? "unknown") as SslStatus;
  const sslSans = parseJsonArray<string>(lastSsl?.sanJson ?? null);
  const sslChain = parseJsonArray<SslChainItem>(lastSsl?.chainJson ?? null);
  const gfwVerdict = (lastGfw?.verdict ?? null) as GfwVerdict | null;
  const evidence = parseEvidence(lastGfw?.evidence ?? null);
  const scheme = target.httpScheme === "auto" ? httpSchemeForPort(target.port) : target.httpScheme;
  const quiet = target.alertsEnabled && target.quietStartMin !== null && target.quietEndMin !== null
    && isMinuteInQuietHours(minuteOfDay(now), target.quietStartMin, target.quietEndMin);
  const httpDescription =
    target.checkMethod === "http"
      ? ` · ${target.httpMethod} ${scheme.toUpperCase()} ${target.httpPath} · 期望 ${target.expectedStatusMin}-${target.expectedStatusMax}`
      : "";

  return (
    <div className="space-y-6">
      <AutoRefresh seconds={60} />
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="break-all text-lg font-semibold">{target.name}</h1>
        <StatusBadge status={status} />
        {targetTags.map((t) => (
          <Badge key={t.id} tone="zinc">{t.name}</Badge>
        ))}
        {!target.alertsEnabled ? <Badge tone="zinc">告警已停用</Badge> : null}
        {target.alertsEnabled && target.maintenanceUntil && target.maintenanceUntil > now ? (
          <Badge tone="amber">维护至 {formatDateTime(target.maintenanceUntil)}（北京时间）</Badge>
        ) : null}
        {target.alertsEnabled && target.quietStartMin !== null && target.quietEndMin !== null ? (
          <Badge tone={quiet ? "amber" : "zinc"}>
            {quiet ? "静默中" : "每日静默"} {minuteText(target.quietStartMin)}–{minuteText(target.quietEndMin)}（{quietHoursTimeZone()}）
          </Badge>
        ) : null}
        <div className="ml-auto flex flex-wrap items-center gap-2">
          <CheckNowButton targetId={target.id} settingsRevision={target.settingsRevision} />
          <Link href={`/targets/${target.id}/edit`} className="btn btn-ghost">
            编辑
          </Link>
          <DeleteTargetButton targetId={target.id} name={target.name} settingsRevision={target.settingsRevision} />
        </div>
      </div>
      <div className="break-words font-mono text-sm text-zinc-500">
        {formatProbeAddress(target)}{target.checkMethod === "tcp" && " · TCP"}
        {httpDescription}
        {target.checkMethod === "http" && target.httpHostHeader && ` · Host ${target.httpHostHeader}`}
        {" "}· 超时 {target.checkMethod === "icmp" ? `${Math.ceil(target.timeoutMs / 1000)} 秒` : `${target.timeoutMs} ms`}
        {" "}· 重试 {target.retries} 次 · 恢复阈值{" "}
        {target.recoveryThreshold} 次
        <p className="mt-1 font-sans text-xs text-zinc-400">
          {latest && `上次探测 ${formatDateTime(latest.ts, { seconds: true })}（北京时间） · `}
          {target.enabled ? `每 ${intervalMinutes} 分钟探测 · 页面每分钟更新` : "已停用，手动诊断不会写入历史或发送告警"}
        </p>
      </div>

      {status === "stale" && (
        <section className="rounded-lg border border-amber-800/50 bg-amber-950/30 p-4 text-sm">
          已超过 3 个探测周期没有新数据，暂时无法判断当前可用性。
          <Link href="/system#scheduler" className="ml-1 text-sky-400 hover:underline">检查后台调度 ↗</Link>
        </section>
      )}
      {target.enabled && openDownIncidentRow && (
        <section className="rounded-lg border border-amber-800/50 bg-amber-950/30 p-4">
          <h2 className="font-semibold">
            {status === "recovering" ? "已重新连通，正在确认稳定性" : "未关闭的连接事件"}
          </h2>
          <p className="mt-1 break-words text-sm">{incidentDetail}</p>
          <p className="mt-2 text-xs text-zinc-400">
            事件 #{openDownIncidentRow.id} · 已开启 {formatDuration(Math.max(0, now - openDownIncidentRow.startedAt))}
          </p>
        </section>
      )}
      {target.enabled && target.sslMonitor && lastSsl && (sslStatus !== "valid" || (sslDaysLeft !== null && sslDaysLeft <= 30)) && (
        <section className="rounded-lg border border-amber-800/50 p-4">
          <strong>证书需要关注</strong>
          <p className="mt-1 text-sm">
            {sslStatus === "valid" ? `剩余 ${sslDaysLeft} 天` : SSL_STATUS_LABELS[sslStatus]}
            {lastSsl.notAfter && ` · 到期 ${formatDateTime(lastSsl.notAfter)}`}
            {" · 检查于 "}{formatDateTime(lastSsl.ts)}
          </p>
        </section>
      )}

      {target.enabled && gfwVerdict === "suspected_blocked" && (
        <p className="text-sm text-amber-400">
          辅助检查异常，疑似被墙。此结果仅供参考，业务连接状态单独判断。{" "}
          <a href="#reachability" className="text-sky-400 hover:underline">查看检测证据 ↓</a>
        </p>
      )}

      <LatencyChart targetId={target.id} snapshotAt={now} latestProbeId={latest?.id ?? null}
        revision={target.probeRevision} intervalMinutes={intervalMinutes} />

      <Card title="最近探测诊断" extra={<span className="text-xs text-zinc-500">最近 {recent.length} 次</span>}>
        {recent.length === 0 ? (
          <p className="text-sm text-zinc-500">
            {target.enabled ? "当前配置暂无探测结果。可点击上方「立即探测连通性」。" : "暂无探测数据。"}
          </p>
        ) : (
          <ul className="divide-y divide-zinc-800/70">
            {recent.map((probe) => {
              const errorKind = probe.ok
                ? null
                : ((probe.errorKind ?? classifyProbeError(probe.error)) as ProbeErrorKind);
              return (
                <li
                  key={probe.id}
                  className="flex flex-wrap items-start justify-between gap-3 py-2.5 first:pt-0 last:pb-0"
                >
                  <span>
                    <span className="font-mono text-xs text-zinc-500">
                      {formatDateTime(probe.ts)} · {probe.method.toUpperCase()}
                    </span>
                    {!probe.ok && probe.error ? (
                      <span className="mt-1 block max-w-3xl break-words font-mono text-xs text-zinc-400">
                        {probe.error}
                      </span>
                    ) : null}
                  </span>
                  {probe.ok ? (
                    <Badge tone={probe.retryCount ? "amber" : "emerald"}>
                      {probe.retryCount ? `重试 ${probe.retryCount} 次后连通` : "正常"} · {formatLatency(probe.latencyMs)}
                    </Badge>
                  ) : (
                    <Badge tone="red">{PROBE_ERROR_LABELS[errorKind ?? "unknown"]}</Badge>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </Card>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Card
          title="SSL 证书"
          extra={lastSsl ? <span className="text-xs text-zinc-500">检查于 {formatDateTime(lastSsl.ts)}</span> : null}
        >
          {target.sslMonitor && target.checkMethod === "icmp" && (
            <p className="mb-2 text-sm text-zinc-400">TLS 端口 {target.port}</p>
          )}
          {target.sslMonitor && target.httpHostHeader && (
            <p className="mb-2 break-all text-sm text-zinc-400">
              证书校验域名 {hostnameFromHostHeader(target.httpHostHeader, target.host)}
            </p>
          )}
          {!target.sslMonitor ? (
            <p className="text-sm text-zinc-500">该目标未开启 SSL 监控。</p>
          ) : !lastSsl ? (
            <p className="text-sm text-zinc-500">
              {target.enabled ? "等待当前地址的证书检查，后台每 5 分钟扫描一次。" : "自动探测已停用。"}
            </p>
          ) : (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center gap-2">
                <Badge tone={sslStatus === "valid" ? "emerald" : "red"}>
                  {SSL_STATUS_LABELS[sslStatus]}
                </Badge>
                <Badge tone={lastSsl.retrieved ? "sky" : "zinc"}>
                  {lastSsl.retrieved ? "已获取证书" : "未获取证书"}
                </Badge>
              </div>
              {lastSsl.error ? (
                <p className="break-words font-mono text-xs text-red-300">{lastSsl.error}</p>
              ) : null}
              <dl className="grid grid-cols-2 gap-4 text-sm">
                <div>
                  <dt className="text-xs text-zinc-500">生效时间</dt>
                  <dd className="mt-1 font-mono">{formatDateTime(lastSsl.notBefore)}</dd>
                </div>
                <div>
                  <dt className="text-xs text-zinc-500">到期时间</dt>
                  <dd className="mt-1 font-mono">{formatDateTime(lastSsl.notAfter)}</dd>
                </div>
                <div>
                  <dt className="text-xs text-zinc-500">剩余天数</dt>
                  <dd
                    className={`mt-1 font-mono text-xl font-semibold ${
                      sslDaysLeft !== null && sslDaysLeft <= 7
                        ? "text-red-400"
                        : sslDaysLeft !== null && sslDaysLeft <= 30
                          ? "text-amber-400"
                          : "text-emerald-400"
                    }`}
                  >
                    {sslDaysLeft === null ? "—" : `${sslDaysLeft} 天`}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-zinc-500">域名 / 证书链 / 自签名</dt>
                  <dd className="mt-1 flex flex-wrap gap-1">
                    <Badge
                      tone={
                        lastSsl.hostnameValid === null
                          ? "zinc"
                          : lastSsl.hostnameValid
                            ? "emerald"
                            : "red"
                      }
                    >
                      域名
                      {lastSsl.hostnameValid === null
                        ? "未知"
                        : lastSsl.hostnameValid
                          ? "匹配"
                          : "不匹配"}
                    </Badge>
                    <Badge
                      tone={
                        lastSsl.chainTrusted === null
                          ? "zinc"
                          : lastSsl.chainTrusted
                            ? "emerald"
                            : "red"
                      }
                    >
                      链
                      {lastSsl.chainTrusted === null
                        ? "未知"
                        : lastSsl.chainTrusted
                          ? "可信"
                          : "不可信"}
                    </Badge>
                    {lastSsl.selfSigned ? <Badge tone="red">自签名</Badge> : null}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-zinc-500">签发者</dt>
                  <dd className="mt-1 truncate">{lastSsl.issuer ?? "—"}</dd>
                </div>
                <div>
                  <dt className="text-xs text-zinc-500">主体 (CN)</dt>
                  <dd className="mt-1 truncate">{lastSsl.subject ?? "—"}</dd>
                </div>
              </dl>
              <details className="space-y-3"><summary className="cursor-pointer text-sm">证书技术详情</summary><div>
                <div className="text-xs text-zinc-500">SAN</div>
                <div className="mt-1 flex flex-wrap gap-1">
                  {sslSans.length ? sslSans.map((san) => <Badge key={san}>{san}</Badge>) : "—"}
                </div>
              </div>
              <div>
                <div className="text-xs text-zinc-500">SHA-256 指纹</div>
                <div className="mt-1 break-all font-mono text-xs text-zinc-300">
                  {lastSsl.fingerprint256 ?? "—"}
                </div>
              </div>
              <div>
                <div className="text-xs text-zinc-500">证书链摘要</div>
                {sslChain.length ? (
                  <ol className="mt-1 space-y-1 text-xs text-zinc-400">
                    {sslChain.map((certificate, index) => (
                      <li key={`${certificate.fingerprint256 ?? certificate.subject}-${index}`}>
                        {index + 1}. {certificate.subject ?? "未知主体"} → {certificate.issuer ?? "未知签发者"}
                      </li>
                    ))}
                  </ol>
                ) : (
                  <div className="mt-1 text-sm text-zinc-500">—</div>
                )}
              </div></details>
            </div>
          )}
        </Card>

        <Card
          title={<span id="reachability" className="block scroll-mt-32">辅助可达性检查（实验）</span>}
          extra={
            lastGfw ? (
              <span className="text-xs text-zinc-500">{formatDateTime(lastGfw.ts)}</span>
            ) : (
              <Badge tone="zinc">实验性</Badge>
            )
          }
        >
          {gfwVerdict === null ? (
            <p className="text-sm text-zinc-500">
              {target.enabled ? "暂无检测数据，等待检测任务执行（每 30 分钟）。" : "自动检测已停用。"}
            </p>
          ) : (
            <>
              <div className="mb-3">
                <Badge
                  tone={
                    gfwVerdict === "ok"
                      ? "emerald"
                      : gfwVerdict === "suspected_blocked"
                        ? "red"
                        : "amber"
                  }
                >
                  {GFW_VERDICT_LABEL[gfwVerdict] ?? gfwVerdict}
                </Badge>
              </div>
              <p className="text-xs leading-relaxed text-zinc-500">
                从监控主机固定检查 TCP 80/443、HTTP 80、HTTPS 443 和 ICMP，独立于业务探测配置。
                连接被拒绝或重置可能是端口未开放。疑似被墙也可能是服务器不可达。
              </p>
              {evidence.length > 0 ? (
                <ul className="mt-3 space-y-1 font-mono text-xs text-zinc-400">
                  {evidence.map((e) => (
                    <li key={e.name} className="flex justify-between gap-4">
                      <span className="shrink-0">{e.name}</span>
                      <span className={e.ok ? "text-emerald-400" : "min-w-0 break-words text-right text-red-400"}>
                        {e.ok ? formatLatency(e.latencyMs) : (e.error ?? "失败")}
                      </span>
                    </li>
                  ))}
                </ul>
              ) : null}
            </>
          )}
        </Card>

        <Card title="最近事件">
          {incidentRows.length === 0 ? (
            <p className="text-sm text-zinc-500">暂无事件记录。</p>
          ) : (
            <ul className="space-y-3">
              {incidentRows.map((i) => (
                <li key={i.id} className="flex items-start justify-between gap-4 text-sm">
                  <span className="min-w-0 break-words">
                    <span className="break-words text-zinc-300">#{i.id} · {i.kind === "down" && "首次异常 · "}{i.summary}</span>
                    <span className="mt-0.5 block text-xs text-zinc-500">
                      {formatDateTime(i.startedAt)}
                      {i.resolvedAt ? ` · 已结束（${formatDateTime(i.resolvedAt)}）` : " · 进行中"}
                    </span>
                  </span>
                  <span className="shrink-0">
                    <Badge tone={i.resolvedAt ? "zinc" : i.kind === "down" ? "red" : "amber"}>
                      {i.kind === "down" ? "连接异常" : i.kind === "ssl" ? "证书" : "可达性异常"}
                    </Badge>
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
    </div>
  );
}
