import { Badge, Card } from "@/components/ui";
import type { schema, Target } from "@/lib/db";
import { formatDateTime, formatLatency } from "@/lib/format";
import { GFW_VERDICT_LABEL, type GfwItem, type GfwVerdict } from "@/lib/probes/classify";
import { hostnameFromHostHeader, type SslChainItem } from "@/lib/probes/ssl";
import { SSL_STATUS_LABELS } from "@/lib/ssl-status";
import type { CertificateChecks } from "@/lib/target-diagnostics";

function parseJsonArray<T>(raw: string | null): T[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as T[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function ValidationBadge({ valid, label, pass, fail }: {
  valid: boolean | null;
  label: string;
  pass: string;
  fail: string;
}) {
  return (
    <Badge tone={valid === null ? "zinc" : valid ? "emerald" : "red"}>
      {label}{valid === null ? "未知" : valid ? pass : fail}
    </Badge>
  );
}

export function CertificateCard({ target, checks }: { target: Target; checks: CertificateChecks }) {
  const { latest: lastSsl, previous } = checks;
  const sslDaysLeft = lastSsl?.daysLeft ?? null;
  const sslStatus = lastSsl?.status ?? "unknown";
  const sslSans = parseJsonArray<string>(lastSsl?.sanJson ?? null);
  const sslChain = parseJsonArray<SslChainItem>(lastSsl?.chainJson ?? null);

  return (
    <Card
      title={<span id="certificate" className="block scroll-mt-32">SSL 证书</span>}
      extra={lastSsl ? <span className="text-xs text-zinc-500">检查于 {formatDateTime(lastSsl.ts, { seconds: true })}</span> : null}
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
          {previous && (
            <div className="space-y-1 rounded-md bg-zinc-800/60 p-3 text-xs text-zinc-300">
              <p className="font-medium">
                {lastSsl.retrieved ? "本次证书指纹与上次不同" : "历史参考 · 上次读到的证书"}
              </p>
              <p>
                {formatDateTime(previous.ts, { seconds: true })} · 当时的检查结果为「{SSL_STATUS_LABELS[previous.status]}」
              </p>
              <p className="break-words">
                到期时间 {formatDateTime(previous.notAfter)} · 签发者 {previous.issuer ?? "—"}
              </p>
              {lastSsl.retrieved && (
                <p className="text-zinc-400">多台服务器可能返回不同证书，可展开技术详情核对指纹。</p>
              )}
            </div>
          )}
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
                  sslDaysLeft === null ? "text-zinc-500"
                    : sslDaysLeft <= 7 ? "text-red-400"
                    : sslDaysLeft <= 30 ? "text-amber-400" : "text-emerald-400"
                }`}
              >
                {sslDaysLeft === null ? "—" : `${sslDaysLeft} 天`}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-zinc-500">域名 / 证书链 / 自签名</dt>
              <dd className="mt-1 flex flex-wrap gap-1">
                <ValidationBadge valid={lastSsl.hostnameValid} label="域名" pass="匹配" fail="不匹配" />
                <ValidationBadge valid={lastSsl.chainTrusted} label="链" pass="可信" fail="不可信" />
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
          <details className="space-y-3">
            <summary className="cursor-pointer text-sm">证书技术详情</summary>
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
            {previous?.fingerprint256 && (
              <div>
                <div className="text-xs text-zinc-500">上次读到的 SHA-256 指纹（历史）</div>
                <div className="mt-1 break-all font-mono text-xs text-zinc-300">{previous.fingerprint256}</div>
              </div>
            )}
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
          </details>
        </div>
      )}
    </Card>
  );
}

export function ReachabilityCard({ enabled, check: lastGfw }: {
  enabled: boolean;
  check: typeof schema.gfwChecks.$inferSelect | undefined;
}) {
  const gfwVerdict = (lastGfw?.verdict ?? null) as GfwVerdict | null;
  const evidence = parseJsonArray<GfwItem>(lastGfw?.evidence ?? null);

  return (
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
          {enabled ? "暂无检测数据，等待检测任务执行（每 30 分钟）。" : "自动检测已停用。"}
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
  );
}
