import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { AutoRefresh } from "@/components/AutoRefresh";
import { DeleteTargetButton } from "@/components/DeleteTargetButton";
import { CheckNowButton } from "@/components/CheckNowButton";
import { LatencyChart } from "@/components/LatencyChart";
import { Badge, Card, StatusBadge } from "@/components/ui";
import { CertificateCard, ReachabilityCard } from "@/components/TargetChecks";
import { getTargetDiagnostics } from "@/lib/target-diagnostics";
import { isMinuteInQuietHours, minuteOfDay, quietHoursTimeZone } from "@/lib/alert-rules";
import { formatProbeAddress, httpSchemeForPort } from "@/lib/target-address";
import { formatDateTime, formatDuration, formatLatency, minuteToTime } from "@/lib/format";
import { readProbeSettings } from "@/lib/probe-settings";
import { parsePositiveId } from "@/lib/validate";
import { getTargetById, probeSnapshot } from "@/lib/queries";
import { certificateAttentionLabel } from "@/lib/ssl-status";
import {
  classifyProbeError,
  PROBE_ERROR_LABELS,
  type ProbeErrorKind,
} from "@/lib/probes/probe-error";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "监控详情" };

export default async function TargetDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const id = parsePositiveId((await params).id);
  if (id === null) notFound();
  const target = await getTargetById(id);
  if (!target) notFound();
  // eslint-disable-next-line react-hooks/purity -- Server Component, Date.now() is safe
  const now = Math.floor(Date.now() / 1000);
  const { targetTags, recent, certificates, lastGfw, incidentRows, openDownIncidentRow } =
    await getTargetDiagnostics(target, now);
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

  const lastSsl = certificates.latest;
  const certificateWarning = certificateAttentionLabel({
    target, sslStatus: lastSsl?.status ?? null, sslDaysLeft: lastSsl?.daysLeft ?? null,
  });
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
            {quiet ? "静默中" : "每日静默"} {minuteToTime(target.quietStartMin)}–{minuteToTime(target.quietEndMin)}（{quietHoursTimeZone()}）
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
            <Link prefetch={false} href={`/incidents?id=${openDownIncidentRow.id}`} className="text-sky-400 hover:underline">
              事件 #{openDownIncidentRow.id}
            </Link>
            {" · 已开启 "}{formatDuration(Math.max(0, now - openDownIncidentRow.startedAt))}
          </p>
        </section>
      )}
      {lastSsl && certificateWarning && (
        <section className="rounded-lg border border-amber-800/50 p-4">
          <strong>证书需要关注</strong>
          <p className="mt-1 text-sm">
            {certificateWarning}
            {lastSsl.notAfter && ` · 到期 ${formatDateTime(lastSsl.notAfter)}`}
            {" · 检查于 "}{formatDateTime(lastSsl.ts)}{" "}
            <a href="#certificate" className="text-sky-400 hover:underline">查看证书详情 ↓</a>
          </p>
        </section>
      )}

      {target.enabled && lastGfw?.verdict === "suspected_blocked" && (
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
        <CertificateCard target={target} checks={certificates} />
        <ReachabilityCard enabled={target.enabled} check={lastGfw} />

        <Card title="最近事件">
          {incidentRows.length === 0 ? (
            <p className="text-sm text-zinc-500">暂无事件记录。</p>
          ) : (
            <ul className="space-y-3">
              {incidentRows.map((i) => (
                <li key={i.id} className="flex items-start justify-between gap-4 text-sm">
                  <span className="min-w-0 break-words">
                    <Link prefetch={false} href={`/incidents?id=${i.id}`} className="text-sky-400 hover:underline">#{i.id}</Link>
                    <span className="break-words text-zinc-300"> · {i.kind === "down" && "首次异常 · "}{i.summary}</span>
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
