import { isIP } from "node:net";
import { formatEscalationSteps, parseEscalationSteps } from "@/lib/alert-rules";
import { isAmbiguousIpv4, validHostHeader } from "@/lib/target-address";

export interface TargetInput {
  name: string;
  host: string;
  port: number;
  kind: "domain" | "ip";
  groupName: string;
  tagId: number | null;
  tagIds: number[];
  expectedTagNames?: string[];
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
  /** 逗号分隔的分钟数；null 表示使用全局默认阶梯。 */
  alertEscalationSteps: string | null;
  enabled: boolean;
  sslMonitor: boolean;
}

const DOMAIN_RE = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*\.?$/i;

/** 接受 URL 中常见的 [IPv6] 写法，数据库统一保存不带方括号的地址。 */
export function normalizeHost(host: string): string {
  const value = host.trim().toLowerCase();
  if (value.startsWith("[") && value.endsWith("]")) {
    const unwrapped = value.slice(1, -1);
    if (isIP(unwrapped) === 6) return unwrapped;
  }
  return value;
}

export function isValidHost(host: string): boolean {
  const normalized = normalizeHost(host);
  if (isIP(normalized) !== 0) return true;
  return normalized.length <= 253 && DOMAIN_RE.test(normalized) && !isAmbiguousIpv4(normalized);
}

/** 接受 JSON 整数或十进制整数字符串，避免 true 或 [1] 被强制转换成目标/标签 1。 */
export function parsePositiveId(value: unknown): number | null {
  const id = typeof value === "string" && /^\d+$/.test(value) ? Number(value) : value;
  return typeof id === "number" && Number.isSafeInteger(id) && id > 0 ? id : null;
}

export function parseIds(value: unknown, limit: number): number[] | null {
  if (!Array.isArray(value) || value.length > limit) return null;
  const ids = new Set<number>();
  for (const raw of value) {
    const id = parsePositiveId(raw);
    if (id === null) return null;
    ids.add(id);
  }
  return [...ids];
}

/** 旧请求可以只传 ID。传入名称时必须与原始、无重复的 tagIds 逐项对应。 */
export function parseExpectedTagNames(names: unknown, ids: unknown, count: number): string[] | null | undefined {
  if (names === undefined) return undefined;
  if (!Array.isArray(ids) || ids.length !== count || !Array.isArray(names) || names.length !== count ||
      !names.every((name) => typeof name === "string")) return null;
  return names;
}

/** 旧客户端可省略版本。已指定但无效或重复的版本不能退回无条件操作。 */
export function expectedSettingsRevision(req: Request): number | null | undefined {
  const values = new URL(req.url).searchParams.getAll("settingsRevision");
  if (!values.length) return undefined;
  if (values.length !== 1) return null;
  return values[0] === "0" ? 0 : parsePositiveId(values[0]);
}

export function validateTargetInput(
  body: unknown,
): { ok: true; value: TargetInput } | { ok: false; error: string } {
  if (body === null || typeof body !== "object") {
    return { ok: false, error: "请求体必须是 JSON 对象" };
  }
  const b = body as Record<string, unknown>;

  const name = typeof b.name === "string" ? b.name.trim() : "";
  if (name.length < 1 || name.length > 64) {
    return { ok: false, error: "名称必填，且不超过 64 个字符" };
  }

  const host = typeof b.host === "string" ? normalizeHost(b.host) : "";
  if (!isValidHost(host)) {
    return { ok: false, error: "host 必须是合法的域名或 IP" };
  }

  const port = parsePositiveId(b.port === undefined ? 443 : b.port);
  if (port === null || port > 65535) {
    return { ok: false, error: "端口必须是 1-65535 的整数" };
  }

  const kind: "domain" | "ip" = isIP(host) !== 0 ? "ip" : "domain";

  const checkMethodRaw = typeof b.checkMethod === "string" ? b.checkMethod : "tcp";
  if (checkMethodRaw !== "tcp" && checkMethodRaw !== "icmp" && checkMethodRaw !== "http") {
    return { ok: false, error: "检测方式只能是 tcp / icmp / http" };
  }

  const httpSchemeRaw = typeof b.httpScheme === "string" ? b.httpScheme : "auto";
  if (httpSchemeRaw !== "auto" && httpSchemeRaw !== "http" && httpSchemeRaw !== "https") {
    return { ok: false, error: "HTTP 协议只能是 auto / http / https" };
  }

  const httpPath = typeof b.httpPath === "string" ? b.httpPath.trim() : "/";
  if (!httpPath.startsWith("/") || httpPath.length > 512 || /[\r\n]/.test(httpPath)) {
    return { ok: false, error: "HTTP 路径必须以 / 开头，且不超过 512 个字符" };
  }

  const httpMethodRaw = typeof b.httpMethod === "string" ? b.httpMethod.toUpperCase() : "GET";
  if (httpMethodRaw !== "GET" && httpMethodRaw !== "HEAD") {
    return { ok: false, error: "HTTP 请求方法只能是 GET / HEAD" };
  }

  const httpHostHeader = typeof b.httpHostHeader === "string" ? b.httpHostHeader.trim() : "";
  if (httpHostHeader.length > 255 || /[\r\n]/.test(httpHostHeader)) {
    return { ok: false, error: "Host 请求头不超过 255 个字符且不能包含换行" };
  }
  const sslMonitor = b.sslMonitor === undefined ? port === 443 || port === 8443
    : b.sslMonitor === true || b.sslMonitor === "true";
  if ((checkMethodRaw === "http" || sslMonitor) && !validHostHeader(httpHostHeader)) {
    return { ok: false, error: "HTTP Host 或证书校验域名请填写主机名，可带端口，不能包含协议、路径或账号。" };
  }

  const expectedStatusMin = Number(b.expectedStatusMin ?? 200);
  const expectedStatusMax = Number(b.expectedStatusMax ?? 399);
  if (
    !Number.isInteger(expectedStatusMin) ||
    !Number.isInteger(expectedStatusMax) ||
    expectedStatusMin < 100 ||
    expectedStatusMax > 599 ||
    expectedStatusMin > expectedStatusMax
  ) {
    return { ok: false, error: "期望状态码必须是 100-599 的有效区间" };
  }

  const timeoutMs = Number(b.timeoutMs ?? 3000);
  if (!Number.isInteger(timeoutMs) || timeoutMs < 500 || timeoutMs > 30_000) {
    return { ok: false, error: "探测超时必须是 500-30000 毫秒的整数" };
  }

  const retries = Number(b.retries ?? 0);
  if (!Number.isInteger(retries) || retries < 0 || retries > 3) {
    return { ok: false, error: "重试次数必须是 0-3 的整数" };
  }

  const recoveryThreshold = Number(b.recoveryThreshold ?? 1);
  if (!Number.isInteger(recoveryThreshold) || recoveryThreshold < 1 || recoveryThreshold > 10) {
    return { ok: false, error: "连续成功恢复阈值必须是 1-10 的整数" };
  }

  const minuteValue = (value: unknown): number | null =>
    value === undefined || value === null || value === "" ? null : Number(value);
  const quietStartMin = minuteValue(b.quietStartMin);
  const quietEndMin = minuteValue(b.quietEndMin);
  const validMinute = (value: number | null) =>
    value === null || (Number.isInteger(value) && value >= 0 && value <= 1439);
  if (!validMinute(quietStartMin) || !validMinute(quietEndMin)) {
    return { ok: false, error: "静默时段必须是 0-1439 的分钟数" };
  }
  if ((quietStartMin === null) !== (quietEndMin === null)) {
    return { ok: false, error: "静默时段的开始和结束必须同时设置" };
  }
  if (quietStartMin !== null && quietStartMin === quietEndMin) {
    return { ok: false, error: "静默时段的开始和结束不能相同" };
  }

  const maintenanceRaw = b.maintenanceUntil;
  const maintenanceUntil = maintenanceRaw === undefined || maintenanceRaw === null || maintenanceRaw === ""
    ? null
    : Number(maintenanceRaw);
  if (
    maintenanceUntil !== null
    && (!Number.isInteger(maintenanceUntil) || maintenanceUntil < 0 || maintenanceUntil > 4_102_444_800)
  ) {
    return { ok: false, error: "维护窗口结束时间无效" };
  }

  const escalationRaw = b.alertEscalationSteps;
  if (
    escalationRaw !== undefined
    && escalationRaw !== null
    && typeof escalationRaw !== "string"
    && typeof escalationRaw !== "number"
  ) {
    return { ok: false, error: "升级阶梯必须是逗号分隔的分钟数" };
  }
  const escalationParsed = parseEscalationSteps(
    escalationRaw === undefined || escalationRaw === null ? "" : String(escalationRaw),
  );
  if (!escalationParsed.ok) return { ok: false, error: escalationParsed.error };
  // 留空统一存为 NULL，表示沿用全局默认阶梯。
  const alertEscalationSteps =
    escalationParsed.value.length === 0 ? null : formatEscalationSteps(escalationParsed.value);

  const groupName = typeof b.groupName === "string" ? b.groupName.trim() : "";
  if (groupName.length > 32) {
    return { ok: false, error: "分组名不超过 32 个字符" };
  }

  const tagIdRaw = b.tagId;
  const tagId = parsePositiveId(tagIdRaw);
  if (tagIdRaw !== undefined && tagIdRaw !== null && tagIdRaw !== "" && tagId === null) {
    return { ok: false, error: "标签 ID 无效" };
  }

  let tagIds: number[] = [];
  if (b.tagIds !== undefined && !Array.isArray(b.tagIds)) {
    return { ok: false, error: "tagIds 必须是标签 ID 数组" };
  }
  if (Array.isArray(b.tagIds)) {
    for (const raw of b.tagIds) {
      const id = parsePositiveId(raw);
      if (id === null) {
        return { ok: false, error: "tagIds 中存在无效的标签 ID" };
      }
      tagIds.push(id);
    }
    tagIds = [...new Set(tagIds)];
    if (tagIds.length > 20) {
      return { ok: false, error: "单个目标最多关联 20 个标签" };
    }
  } else if (tagId !== null) {
    tagIds = [tagId];
  }
  const expectedTagNames = parseExpectedTagNames(b.expectedTagNames, b.tagIds, tagIds.length);
  if (expectedTagNames === null) return { ok: false, error: "标签名称与所选标签不匹配" };

  return {
    ok: true,
    value: {
      name,
      host,
      port,
      kind,
      groupName,
      tagId,
      tagIds,
      expectedTagNames,
      checkMethod: checkMethodRaw,
      httpScheme: httpSchemeRaw,
      httpPath,
      httpMethod: httpMethodRaw,
      httpHostHeader,
      expectedStatusMin,
      expectedStatusMax,
      timeoutMs,
      retries,
      recoveryThreshold,
      alertsEnabled: b.alertsEnabled === undefined ? true : b.alertsEnabled === true || b.alertsEnabled === "true",
      alertDownEnabled: b.alertDownEnabled === undefined ? true : b.alertDownEnabled === true || b.alertDownEnabled === "true",
      alertSslEnabled: b.alertSslEnabled === undefined ? true : b.alertSslEnabled === true || b.alertSslEnabled === "true",
      alertGfwEnabled: b.alertGfwEnabled === undefined ? true : b.alertGfwEnabled === true || b.alertGfwEnabled === "true",
      quietStartMin,
      quietEndMin,
      maintenanceUntil,
      alertEscalationEnabled:
        b.alertEscalationEnabled === undefined
          ? true
          : b.alertEscalationEnabled === true || b.alertEscalationEnabled === "true",
      alertEscalationSteps,

      enabled: b.enabled === undefined ? true : b.enabled === true || b.enabled === "true",
      sslMonitor,
    },
  };
}
