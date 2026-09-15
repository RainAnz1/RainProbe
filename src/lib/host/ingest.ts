import type { schema as dbSchema } from "@/lib/db";

/**
 * Agent 上报的主机指标净化。
 *
 * Agent 上报一律视为不可信输入，这里是唯一的入口：
 *
 * - `ts` **恒为服务端时间**，`agentTs` 只用于判断时钟偏移。
 * - 三个 JSON 列都按 key 白名单**逐字段重建**，不是原样序列化。一个有 bug 或者被攻陷的
 *   Agent 发来 `{ pid, name, cmdline: "--password=..." }`，`cmdline` 也进不了库。
 * - 聚合值（`diskMaxUsedPct` / `memUsedPct`）由净化后的输入服务端重算，
 *   丢弃 Agent 自报的结果。
 * - 单个字段非法只把该列置 `null`，不拒整条样本——一个采集不到负载的平台
 *   不应该连内存和磁盘都上报不了。
 */

export const HOST_METRICS_CLOCK_SKEW_LIMIT = 300;
/** 同节点最小上报间隔。正常间隔 60 秒，20 秒足以挡住重试风暴又不误伤抖动。 */
export const HOST_METRICS_DEDUP_WINDOW = 20;
export const HOST_METRICS_MAX_BODY_BYTES = 65_536;

const MAX_DISKS = 16;
const MAX_IFACES = 8;
const MAX_PROCS = 10;
/** 单个 JSON 列的上限，超出就置 null；数据库不该被一个超长挂载点列表撑爆。 */
const MAX_JSON_CHARS = 4096;
const MAX_TEXT = 64;
/**
 * 控制字符（C0 与 DEL）。用 RegExp 构造函数而不是字面量，
 * 免得源码里出现真正的控制字节让文件变成二进制。
 */
const CONTROL_CHARS = new RegExp("[\\u0000-\\u001f\\u007f]", "g");
/** 约 1 EiB，任何真实机器的容量和内存都远小于它 */
const MAX_BYTES_VALUE = 2 ** 60;

export type HostMetricsRow = typeof dbSchema.hostMetrics.$inferInsert;

export type SanitizeResult =
  | { ok: true; row: HostMetricsRow }
  | { ok: false; reason: "clock_skew" | "invalid_shape" };

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** 数值白名单：拒 NaN / Infinity / 非数字，并把结果钳制到合理区间。 */
function finiteOrNull(value: unknown, min: number, max: number): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  if (value < min || value > max) return Math.min(max, Math.max(min, value));
  return value;
}

function intOrNull(value: unknown, min: number, max: number): number | null {
  const num = finiteOrNull(value, min, max);
  return num === null ? null : Math.trunc(num);
}

/** 文本一律截断并剥掉控制字符，避免上报内容污染页面或日志。 */
function textOrEmpty(value: unknown): string {
  if (typeof value !== "string") return "";
  return value.replace(CONTROL_CHARS, "").slice(0, MAX_TEXT);
}

/**
 * 序列化 JSON 列。空数组和超长内容都落 null，读取方只需要判断 null。
 *
 * 超长时**整列置 null 而不是截断**——半截 JSON 解析不出来，比没有更糟。
 * 数组条数上限和 64 字符的文本上限已经把三个列都框在 4 KiB 以内，
 * 这里是第二道防线，防的是将来有人放宽上限时忘了看写入体积。
 */
export function jsonColumn(list: unknown[]): string | null {
  if (list.length === 0) return null;
  const text = JSON.stringify(list);
  return text.length > MAX_JSON_CHARS ? null : text;
}

export interface SanitizedDisk {
  mount: string;
  fsType: string;
  totalBytes: number | null;
  freeBytes: number | null;
  usedPct: number | null;
}

export interface SanitizedIface {
  iface: string;
  rxBytesPerSec: number | null;
  txBytesPerSec: number | null;
}

export interface SanitizedProcess {
  pid: number | null;
  name: string;
  cpuPct: number | null;
  rssBytes: number | null;
}

/** 按 key 重建，不透传。多出来的字段（尤其是命令行）在这里被丢弃。 */
export function sanitizeDisks(raw: unknown): SanitizedDisk[] {
  if (!Array.isArray(raw)) return [];
  const out: SanitizedDisk[] = [];
  for (const item of raw.slice(0, MAX_DISKS)) {
    if (!isPlainObject(item)) continue;
    const mount = textOrEmpty(item.mount);
    if (!mount) continue;
    out.push({
      mount,
      fsType: textOrEmpty(item.fsType),
      totalBytes: intOrNull(item.totalBytes, 0, MAX_BYTES_VALUE),
      freeBytes: intOrNull(item.freeBytes, 0, MAX_BYTES_VALUE),
      usedPct: finiteOrNull(item.usedPct, 0, 100),
    });
  }
  return out;
}

export function sanitizeInterfaces(raw: unknown): SanitizedIface[] {
  if (!Array.isArray(raw)) return [];
  const out: SanitizedIface[] = [];
  for (const item of raw.slice(0, MAX_IFACES)) {
    if (!isPlainObject(item)) continue;
    const iface = textOrEmpty(item.iface);
    if (!iface) continue;
    out.push({
      iface,
      rxBytesPerSec: finiteOrNull(item.rxBytesPerSec, 0, MAX_BYTES_VALUE),
      txBytesPerSec: finiteOrNull(item.txBytesPerSec, 0, MAX_BYTES_VALUE),
    });
  }
  return out;
}

/**
 * 进程列表只保留 pid / name / cpuPct / rssBytes 四个 key。
 * 这是本模块最重要的一条：命令行参数、环境变量、启动路径都不在白名单里，
 * 因此无论 Agent 发来什么都进不了数据库。
 */
export function sanitizeProcesses(raw: unknown): SanitizedProcess[] {
  if (!Array.isArray(raw)) return [];
  const out: SanitizedProcess[] = [];
  for (const item of raw.slice(0, MAX_PROCS)) {
    if (!isPlainObject(item)) continue;
    const name = textOrEmpty(item.name);
    if (!name) continue;
    out.push({
      pid: intOrNull(item.pid, 0, 2 ** 31),
      name,
      cpuPct: finiteOrNull(item.cpuPct, 0, 100),
      rssBytes: intOrNull(item.rssBytes, 0, MAX_BYTES_VALUE),
    });
  }
  return out;
}

export function sanitizeHostMetricsSample(
  raw: unknown,
  nodeId: string,
  now: number,
): SanitizeResult {
  if (!isPlainObject(raw)) return { ok: false, reason: "invalid_shape" };
  if (typeof raw.agentTs === "number" && Number.isFinite(raw.agentTs)) {
    if (Math.abs(raw.agentTs - now) > HOST_METRICS_CLOCK_SKEW_LIMIT) {
      return { ok: false, reason: "clock_skew" };
    }
  }

  const disks = sanitizeDisks(raw.disks);
  const interfaces = sanitizeInterfaces(raw.netInterfaces);
  const processes = sanitizeProcesses(raw.topProcesses);

  const memTotalBytes = intOrNull(raw.memTotalBytes, 0, MAX_BYTES_VALUE);
  const memAvailableBytes = intOrNull(raw.memAvailableBytes, 0, MAX_BYTES_VALUE);
  // 服务端重算，不采用 Agent 自报的聚合值。
  const memUsedPct =
    memTotalBytes !== null && memTotalBytes > 0 && memAvailableBytes !== null
      ? Math.min(100, Math.max(0, 100 * (1 - memAvailableBytes / memTotalBytes)))
      : null;
  const diskPcts = disks.map((d) => d.usedPct).filter((p): p is number => p !== null);
  const diskMaxUsedPct = diskPcts.length > 0 ? Math.max(...diskPcts) : null;

  return {
    ok: true,
    row: {
      nodeId,
      // 恒为服务端时间。Agent 的时钟只用于上面的偏移判断。
      ts: now,
      platform: textOrEmpty(raw.platform),
      intervalSec: intOrNull(raw.intervalSec, 0, 86_400),
      cpuPct: finiteOrNull(raw.cpuPct, 0, 100),
      cpuIowaitPct: finiteOrNull(raw.cpuIowaitPct, 0, 100),
      cpuCount: intOrNull(raw.cpuCount, 0, 4096),
      load1: finiteOrNull(raw.load1, 0, 100_000),
      load5: finiteOrNull(raw.load5, 0, 100_000),
      load15: finiteOrNull(raw.load15, 0, 100_000),
      memTotalBytes,
      memAvailableBytes,
      memUsedPct,
      swapTotalBytes: intOrNull(raw.swapTotalBytes, 0, MAX_BYTES_VALUE),
      swapUsedBytes: intOrNull(raw.swapUsedBytes, 0, MAX_BYTES_VALUE),
      diskMaxUsedPct,
      disksJson: jsonColumn(disks),
      netRxBytesPerSec: finiteOrNull(raw.netRxBytesPerSec, 0, MAX_BYTES_VALUE),
      netTxBytesPerSec: finiteOrNull(raw.netTxBytesPerSec, 0, MAX_BYTES_VALUE),
      netJson: jsonColumn(interfaces),
      procsTotal: intOrNull(raw.procsTotal, 0, 4_194_304),
      procsRunning: intOrNull(raw.procsRunning, 0, 4_194_304),
      topProcsJson: jsonColumn(processes),
      uptimeSec: intOrNull(raw.uptimeSec, 0, 100 * 365 * 86_400),
    },
  };
}
