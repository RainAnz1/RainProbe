import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { DeleteTargetButton } from "@/components/DeleteTargetButton";
import { CheckNowButton } from "@/components/CheckNowButton";
import { LatencyChart } from "@/components/LatencyChart";
import { Badge, Card, StatusBadge } from "@/components/ui";
import { db, schema } from "@/lib/db";
import { formatDateTime, formatLatency } from "@/lib/format";
import {
  DOWN_THRESHOLD,
  getNodeProbeComparison,
  getTargetById,
  statusFromRecentProbes,
} from "@/lib/queries";
import { getTargetTags } from "@/lib/tags";
import { and, desc, eq, isNull } from "drizzle-orm";
import { GFW_VERDICT_LABEL, type GfwItem, type GfwVerdict } from "@/lib/probes/classify";
import {
  classifyProbeError,
  PROBE_ERROR_LABELS,
  type ProbeErrorKind,
} from "@/lib/probes/probe-error";
import {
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
  const { id: idRaw } = await params;
  const id = Number(idRaw);
  if (!Number.isInteger(id)) notFound();
  const target = await getTargetById(id);
  if (!target) notFound();
  const targetTags = await getTargetTags(id);
  // eslint-disable-next-line react-hooks/purity -- Server Component, Date.now() is safe
  const now = Math.floor(Date.now() / 1000);
  const nodeComparison = await getNodeProbeComparison(id);
  const gfwNodeRows = nodeComparison.filter((c) => c.gfwVerdict !== null);

  const recent = await db
    .select()
    .from(schema.probeResults)
    .where(eq(schema.probeResults.targetId, id))
    .orderBy(desc(schema.probeResults.ts))
    .limit(Math.max(10, target.recoveryThreshold, DOWN_THRESHOLD));

  const [lastSsl] = await db
    .select()
    .from(schema.sslChecks)
    .where(eq(schema.sslChecks.targetId, id))
    .orderBy(desc(schema.sslChecks.ts))
    .limit(1);
  const [lastGfw] = await db
    .select()
    .from(schema.gfwChecks)
    .where(eq(schema.gfwChecks.targetId, id))
    .orderBy(desc(schema.gfwChecks.ts))
    .limit(1);
  const routeRows = await db
    .select()
    .from(schema.routeChecks)
    .where(eq(schema.routeChecks.targetId, id))
    .orderBy(desc(schema.routeChecks.ts))
    .limit(30);
  const incidentRows = await db
    .select()
    .from(schema.incidents)
    .where(eq(schema.incidents.targetId, id))
    .orderBy(desc(schema.incidents.startedAt))
    .limit(10);
  const [openDownIncidentRow] = await db
    .select({ id: schema.incidents.id })
    .from(schema.incidents)
    .where(
      and(
        eq(schema.incidents.targetId, id),
        eq(schema.incidents.kind, "down"),
        isNull(schema.incidents.resolvedAt),
      ),
    )
    .limit(1);
  const hasOpenDownIncident = Boolean(openDownIncidentRow);
  const status = statusFromRecentProbes(
    recent,
    target.recoveryThreshold,
    hasOpenDownIncident,
  );

  // 每个节点只保留最新一条
  const seenNodes = new Set<string>();
  const latestRouteRows = routeRows.filter((r) => {
    if (seenNodes.has(r.node)) return false;
    seenNodes.add(r.node);
    return true;
  });

  const sslDaysLeft = lastSsl?.daysLeft ?? null;
  const sslStatus = (lastSsl?.status ?? "unknown") as SslStatus;
  const sslSans = parseJsonArray<string>(lastSsl?.sanJson ?? null);
  const sslChain = parseJsonArray<SslChainItem>(lastSsl?.chainJson ?? null);
  const gfwVerdict = (lastGfw?.verdict ?? null) as GfwVerdict | null;
  const evidence = parseEvidence(lastGfw?.evidence ?? null);
  const httpDescription =
    target.checkMethod === "http"
      ? ` · ${target.httpMethod} ${target.httpScheme.toUpperCase()} ${target.httpPath} · 期望 ${target.expectedStatusMin}-${target.expectedStatusMax}`
      : "";

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-lg font-semibold">{target.name}</h1>
        <StatusBadge status={status} />
        {targetTags.map((t) => (
          <Badge key={t.id} tone="zinc">{t.name}</Badge>
        ))}
        {!target.enabled ? <Badge tone="zinc">已停用</Badge> : null}
        {!target.alertsEnabled ? <Badge tone="zinc">告警已停用</Badge> : null}
        {target.alertsEnabled && target.maintenanceUntil && target.maintenanceUntil > now ? (
          <Badge tone="amber">维护至 {formatDateTime(target.maintenanceUntil)}</Badge>
        ) : null}
        {target.alertsEnabled && target.quietStartMin !== null && target.quietEndMin !== null ? (
          <Badge tone="sky">静默 {minuteText(target.quietStartMin)}–{minuteText(target.quietEndMin)}</Badge>
        ) : null}
        <div className="ml-auto flex flex-wrap items-center gap-2">
          <CheckNowButton targetId={target.id} />
          <Link href={`/targets/${target.id}/edit`} className="btn btn-ghost">
            编辑
          </Link>
          <DeleteTargetButton targetId={target.id} name={target.name} />
        </div>
      </div>
      <div className="font-mono text-sm text-zinc-500">
        {target.host}:{target.port} · {target.checkMethod.toUpperCase()}
        {httpDescription} · 超时 {target.timeoutMs}ms · 重试 {target.retries} 次 · 恢复阈值{" "}
        {target.recoveryThreshold} 次
      </div>

      <LatencyChart targetId={target.id} />

      <Card title="最近探测诊断" extra={<span className="text-xs text-zinc-500">最近 {recent.length} 次</span>}>
        {recent.length === 0 ? (
          <p className="text-sm text-zinc-500">暂无探测数据。</p>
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
                    <Badge tone="emerald">正常 · {formatLatency(probe.latencyMs)}</Badge>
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
          {!target.sslMonitor ? (
            <p className="text-sm text-zinc-500">该目标未开启 SSL 监控。</p>
          ) : !lastSsl ? (
            <p className="text-sm text-zinc-500">等待后台执行证书首检（每 5 分钟扫描新目标）。</p>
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
              <div>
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
              </div>
            </div>
          )}
        </Card>

        <Card
          title="探测节点对比"
          extra={
            <span className="text-xs text-zinc-500">
              {nodeComparison.length} 个活跃节点 · 最近 10 次
            </span>
          }
        >
          {nodeComparison.length === 0 ? (
            <p className="text-sm text-zinc-500">
              暂无节点数据。内置节点会随 worker 自动上报；如需多地域对比，请前往{" "}
              <Link className="text-sky-400" href="/nodes">
                探测节点
              </Link>{" "}
              注册远程节点。
            </p>
          ) : (
            <ul className="space-y-2">
              {nodeComparison.map((c) => (
                <li key={c.node.id} className="flex items-center justify-between gap-4 text-sm">
                  <span className="min-w-0">
                    <Badge tone={c.node.region === "cn" ? "amber" : c.node.region === "overseas" ? "sky" : "zinc"}>
                      {c.node.region === "cn" ? "国内" : c.node.region === "overseas" ? "海外" : "未分类"}
                    </Badge>
                    <span className="ml-2 text-zinc-200">{c.node.name}</span>
                    {c.node.isp ? (
                      <span className="ml-2 text-xs text-zinc-600">{c.node.isp}</span>
                    ) : null}
                  </span>
                  <span className="flex shrink-0 items-center gap-3">
                    <span
                      className={`font-mono ${
                        c.successRate !== null && c.successRate >= 99
                          ? "text-emerald-400"
                          : c.successRate !== null && c.successRate >= 90
                            ? "text-amber-400"
                            : "text-red-400"
                      }`}
                    >
                      {c.successRate}%
                    </span>
                    <span className={`font-mono ${c.lastOk ? "text-zinc-200" : "text-red-400"}`}>
                      {c.avgLatencyMs !== null ? formatLatency(c.avgLatencyMs) : "—"}
                    </span>
                    <span className="text-xs text-zinc-600">
                      {c.lastTs !== null ? formatDateTime(c.lastTs) : "—"}
                    </span>
                  </span>
                </li>
              ))}
            </ul>
          )}
          {nodeComparison.length > 1 ? (
            <p className="mt-3 text-xs leading-relaxed text-zinc-500">
              宕机事件需所有活跃节点同时判定失败才会开启，任一节点恢复即可关闭，避免单点网络抖动误报。
            </p>
          ) : null}
        </Card>

        <Card
          title="被墙检测（实验）"
          extra={
            lastGfw ? (
              <span className="text-xs text-zinc-500">{formatDateTime(lastGfw.ts)}</span>
            ) : (
              <Badge tone="zinc">实验性</Badge>
            )
          }
        >
          {gfwVerdict === null ? (
            <p className="text-sm text-zinc-500">暂无检测数据，等待检测任务执行（每 30 分钟）。</p>
          ) : (
            <>
              <div className="mb-3">
                <Badge
                  tone={
                    gfwVerdict === "ok"
                      ? "emerald"
                      : gfwVerdict === "suspected_blocked" || gfwVerdict === "confirmed_blocked"
                        ? "red"
                        : "amber"
                  }
                >
                  {GFW_VERDICT_LABEL[gfwVerdict] ?? gfwVerdict}
                </Badge>
              </div>
              {gfwNodeRows.length > 1 ? (
                <ul className="mb-3 space-y-1 text-xs">
                  {gfwNodeRows.map((c) => (
                    <li key={c.node.id} className="flex items-center justify-between gap-4">
                      <span className="text-zinc-400">
                        {c.node.region === "cn" ? "国内" : c.node.region === "overseas" ? "海外" : "未分类"}
                        <span className="ml-2 text-zinc-300">{c.node.name}</span>
                      </span>
                      <span
                        className={
                          c.gfwVerdict === "ok"
                            ? "text-emerald-400"
                            : c.gfwVerdict === "suspected_blocked" ||
                                c.gfwVerdict === "confirmed_blocked"
                              ? "text-red-400"
                              : "text-amber-400"
                        }
                      >
                        {GFW_VERDICT_LABEL[c.gfwVerdict as GfwVerdict] ?? c.gfwVerdict}
                      </span>
                    </li>
                  ))}
                </ul>
              ) : null}
              <p className="text-xs leading-relaxed text-zinc-500">
                {gfwNodeRows.length > 1
                  ? "跨区域判定：国内节点全部超时且海外节点可达时判为「确认被墙」；两端都不可达则判为「服务无响应」。"
                  : "单探测点启发式判定：「疑似被墙」也可能是服务器宕机，注册国内探测节点后可自动确认。"}
                {" "}
                本检测固定探测 80/443 与 ICMP，不使用目标配置的端口；若对端以 RST 方式阻断，会被判为「服务无响应」。
              </p>
              {evidence.length > 0 ? (
                <ul className="mt-3 space-y-1 font-mono text-xs text-zinc-400">
                  {evidence.map((e) => (
                    <li key={e.name} className="flex justify-between gap-4">
                      <span>{e.name}</span>
                      <span className={e.ok ? "text-emerald-400" : "text-red-400"}>
                        {e.ok ? formatLatency(e.latencyMs) : (e.error ?? "失败")}
                      </span>
                    </li>
                  ))}
                </ul>
              ) : null}
            </>
          )}
        </Card>

        <Card title="亚太节点延迟（实验）" extra={<Badge tone="sky">第三方参考 · 非大陆视角</Badge>}>
          {latestRouteRows.length === 0 ? (
            <p className="text-sm text-zinc-500">
              暂无第三方节点数据（每 6 小时更新，依赖第三方接口可用性）。check-host.net
              无中国大陆节点，此处为香港/新加坡/东京等最接近的观察点。
            </p>
          ) : (
            <ul className="space-y-2">
              {latestRouteRows.map((r) => (
                <li key={r.id} className="flex items-center justify-between gap-4 text-sm">
                  <span className="min-w-0">
                    <Badge tone="sky">{r.isp}</Badge>
                    <span className="ml-2 font-mono text-xs text-zinc-500">{r.node}</span>
                  </span>
                  <span className="flex shrink-0 items-center gap-3">
                    <span className={`font-mono ${r.ok ? "text-zinc-200" : "text-red-400"}`}>
                      {r.ok ? formatLatency(r.avgLatencyMs) : "失败"}
                    </span>
                    <span className="text-xs text-zinc-600">{formatDateTime(r.ts)}</span>
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card title="最近事件">
          {incidentRows.length === 0 ? (
            <p className="text-sm text-zinc-500">暂无事件记录。</p>
          ) : (
            <ul className="space-y-3">
              {incidentRows.map((i) => (
                <li key={i.id} className="flex items-start justify-between gap-4 text-sm">
                  <span>
                    <span className="text-zinc-300">{i.summary}</span>
                    <span className="mt-0.5 block text-xs text-zinc-500">
                      {formatDateTime(i.startedAt)}
                      {i.resolvedAt ? ` · 已恢复（${formatDateTime(i.resolvedAt)}）` : " · 进行中"}
                    </span>
                  </span>
                  <Badge tone={i.kind === "down" ? "red" : i.kind === "ssl" ? "amber" : "sky"}>
                    {i.kind === "down" ? "宕机" : i.kind === "ssl" ? "证书" : "被墙"}
                  </Badge>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
    </div>
  );
}
