import { readdir, readFile, statfs } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

/**
 * 主机资源采集器。只使用 Node 内置模块，worker 与 agent 共用。
 *
 * 三条不可动摇的约束：
 *
 * 1. **只记进程名。** 进程名取 `/proc/<pid>/comm`，绝不读 `/proc/<pid>/cmdline`、
 *    环境变量或启动参数——命令行里经常带 `--password=` / `--token=`。
 * 2. **`null` 永远不能变成 `0`。** CPU 使用率和网速是两次采样的增量，首份样本、
 *    计数器回绕和长时间挂起都必须是 `null`。写 `0` 会让「没有数据」在图上长得
 *    和「机器很闲」一模一样。
 * 3. **`sample()` 永不抛异常。** 每个读取器都包一层 `safe()`，所有字段可空，
 *    缺少 `/proc` 的平台只是拿到更多 `null`，不会让 worker 整轮任务失败。
 */

/** Linux 时钟节拍。Node 内置模块不暴露 sysconf，主流内核为 100。 */
const USER_HZ = 100;
/** 内存页大小假设值。16k/64k 页的 arm64 内核上 rssBytes 会偏小，UI 标为近似值。 */
const PAGE_SIZE = 4096;
/** 增量跨度上限：进程被挂起太久时增量没有意义，重新播种即可。 */
const MAX_ELAPSED_SEC = 600;
/** 单轮最多扫描的 pid 数，避免进程爆炸时采集本身变成负担。 */
const MAX_PID_SCAN = 2048;
const MAX_DISKS = 8;

/** 只统计真实文件系统；tmpfs / overlay / cgroup 等伪文件系统没有容量监控意义。 */
const REAL_FILESYSTEMS = new Set([
  "ext2",
  "ext3",
  "ext4",
  "xfs",
  "btrfs",
  "zfs",
  "f2fs",
  "jfs",
  "reiserfs",
  "ntfs",
  "ntfs3",
  "vfat",
  "exfat",
  "ufs",
  "apfs",
  "hfs",
  "hfsplus",
]);

/** 虚拟网卡前缀：容器网桥和回环的流量不是这台机器对外的真实带宽。 */
const VIRTUAL_IFACE_PREFIXES = ["lo", "veth", "br-", "docker", "virbr", "tap", "tun", "kube"];

export interface DiskUsage {
  mount: string;
  fsType: string;
  totalBytes: number;
  freeBytes: number;
  usedPct: number;
}

export interface NetInterfaceRate {
  iface: string;
  rxBytesPerSec: number;
  txBytesPerSec: number;
}

export interface ProcessInfo {
  pid: number;
  /** 仅 /proc/<pid>/comm，不含任何命令行参数 */
  name: string;
  cpuPct: number | null;
  rssBytes: number | null;
}

export interface HostMetricsSample {
  platform: string;
  intervalSec: number | null;
  cpuPct: number | null;
  cpuIowaitPct: number | null;
  cpuCount: number | null;
  load1: number | null;
  load5: number | null;
  load15: number | null;
  memTotalBytes: number | null;
  memAvailableBytes: number | null;
  memUsedPct: number | null;
  swapTotalBytes: number | null;
  swapUsedBytes: number | null;
  diskMaxUsedPct: number | null;
  disks: DiskUsage[];
  netRxBytesPerSec: number | null;
  netTxBytesPerSec: number | null;
  netInterfaces: NetInterfaceRate[];
  procsTotal: number | null;
  procsRunning: number | null;
  topProcesses: ProcessInfo[];
  uptimeSec: number | null;
}

export interface HostMetricsOptions {
  /** procfs 根目录。容器内挂载宿主机 /proc 时设为 /hostproc */
  procRoot: string;
  /** 宿主机根文件系统前缀。容器内挂载宿主机 / 时设为 /hostfs */
  rootFs: string;
  /** 只统计这些挂载点；为空表示自动发现 */
  diskMounts: string[];
  /** 只统计这些网卡；为空表示自动发现并排除虚拟网卡 */
  netIfaces: string[];
  /** Top 进程数量，0 表示完全不扫描进程 */
  topProcesses: number;
  platform: string;
}

export interface CpuTimes {
  idle: number;
  iowait: number;
  total: number;
}

export interface MemInfo {
  memTotalBytes: number | null;
  memAvailableBytes: number | null;
  swapTotalBytes: number | null;
  swapUsedBytes: number | null;
}

export interface LoadAvg {
  load1: number | null;
  load5: number | null;
  load15: number | null;
  procsRunning: number | null;
  procsTotal: number | null;
}

export interface NetCounters {
  rx: number;
  tx: number;
}

export interface ProcPidStat {
  state: string;
  /** utime + stime，单位 jiffies */
  jiffies: number;
  /** 进程启动时刻（jiffies），与 pid 组成复合键防止 PID 复用串味 */
  startTime: number;
  rssBytes: number;
}

function csv(value: string | undefined): string[] {
  if (!value) return [];
  return value
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

function clampPct(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(100, Math.max(0, value));
}

async function safe<T>(fn: () => Promise<T>): Promise<T | null> {
  try {
    return await fn();
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// 纯解析函数：可以直接用字符串 fixture 在任何平台上测试
// ---------------------------------------------------------------------------

/** 解析 /proc/stat 首行的聚合 CPU 时间。`idle` 与 `iowait` 分开返回便于算 iowait 占比。 */
export function parseProcStatCpu(text: string): CpuTimes | null {
  for (const line of text.split("\n")) {
    if (!line.startsWith("cpu ")) continue;
    const fields = line.trim().split(/\s+/).slice(1).map(Number);
    if (fields.length < 4 || fields.some((n) => !Number.isFinite(n))) return null;
    const idle = fields[3] ?? 0;
    const iowait = fields[4] ?? 0;
    const total = fields.reduce((sum, n) => sum + n, 0);
    if (total <= 0) return null;
    return { idle, iowait, total };
  }
  return null;
}

/**
 * 由两次 /proc/stat 采样算出使用率。
 * 计数器回绕或时间未推进时返回 `null`，绝不退化成 0。
 */
export function computeCpuPct(
  prev: CpuTimes,
  cur: CpuTimes,
): { cpuPct: number; iowaitPct: number } | null {
  const dTotal = cur.total - prev.total;
  const dIdleAll = cur.idle + cur.iowait - (prev.idle + prev.iowait);
  const dIowait = cur.iowait - prev.iowait;
  if (dTotal <= 0 || dIdleAll < 0) return null;
  return {
    cpuPct: clampPct(100 * (1 - dIdleAll / dTotal)),
    iowaitPct: clampPct(100 * (dIowait / dTotal)),
  };
}

/** 单调递增计数器的差分速率。回绕（当前值小于上次）一律返回 `null`。 */
export function computeRate(prev: number, cur: number, elapsedSec: number): number | null {
  if (!(elapsedSec > 0)) return null;
  if (!Number.isFinite(prev) || !Number.isFinite(cur)) return null;
  if (cur < prev) return null;
  return (cur - prev) / elapsedSec;
}

/** 解析 /proc/meminfo。老内核没有 MemAvailable 时回退 MemFree + Buffers + Cached。 */
export function parseMeminfo(text: string): MemInfo {
  const kb = new Map<string, number>();
  for (const line of text.split("\n")) {
    const match = /^(\w+):\s+(\d+)/.exec(line);
    if (match) kb.set(match[1], Number(match[2]));
  }
  const bytes = (key: string): number | null => {
    const value = kb.get(key);
    return value === undefined || !Number.isFinite(value) ? null : value * 1024;
  };
  let available = bytes("MemAvailable");
  if (available === null) {
    const free = bytes("MemFree");
    if (free !== null) {
      available = free + (bytes("Buffers") ?? 0) + (bytes("Cached") ?? 0);
    }
  }
  const swapTotal = bytes("SwapTotal");
  const swapFree = bytes("SwapFree");
  return {
    memTotalBytes: bytes("MemTotal"),
    memAvailableBytes: available,
    swapTotalBytes: swapTotal,
    swapUsedBytes: swapTotal !== null && swapFree !== null ? Math.max(0, swapTotal - swapFree) : null,
  };
}

/** 解析 /proc/loadavg，例如 `0.12 0.20 0.18 2/214 31337`。 */
export function parseLoadAvg(text: string): LoadAvg {
  const fields = text.trim().split(/\s+/);
  const num = (index: number): number | null => {
    const value = Number(fields[index]);
    return Number.isFinite(value) ? value : null;
  };
  const empty: LoadAvg = {
    load1: null,
    load5: null,
    load15: null,
    procsRunning: null,
    procsTotal: null,
  };
  if (fields.length < 3) return empty;
  const procs = /^(\d+)\/(\d+)$/.exec(fields[3] ?? "");
  return {
    load1: num(0),
    load5: num(1),
    load15: num(2),
    procsRunning: procs ? Number(procs[1]) : null,
    procsTotal: procs ? Number(procs[2]) : null,
  };
}

/** 解析 /proc/net/dev 的累计收发字节数。 */
export function parseNetDev(text: string): Map<string, NetCounters> {
  const result = new Map<string, NetCounters>();
  for (const line of text.split("\n")) {
    const colon = line.indexOf(":");
    if (colon < 0) continue;
    const iface = line.slice(0, colon).trim();
    if (!iface) continue;
    const fields = line
      .slice(colon + 1)
      .trim()
      .split(/\s+/)
      .map(Number);
    // 接收 8 个字段后紧跟发送字段，rx_bytes 在 0、tx_bytes 在 8。
    if (fields.length < 9) continue;
    const rx = fields[0];
    const tx = fields[8];
    if (!Number.isFinite(rx) || !Number.isFinite(tx)) continue;
    result.set(iface, { rx, tx });
  }
  return result;
}

/**
 * 解析 /proc/<pid>/stat。
 *
 * comm 字段本身可以包含空格和括号（例如 `1234 (my (weird) proc) S 1 ...`），
 * 所以必须按**最后一个** `)` 定位，不能直接按空格切。
 */
export function parseProcPidStat(text: string): ProcPidStat | null {
  const close = text.lastIndexOf(")");
  if (close < 0) return null;
  // rest[i] 对应 stat 的第 (i + 3) 个字段（1 起数），即 rest[0] 是 state。
  const rest = text.slice(close + 1).trim().split(/\s+/);
  if (rest.length < 22) return null;
  const utime = Number(rest[11]);
  const stime = Number(rest[12]);
  const startTime = Number(rest[19]);
  const rssPages = Number(rest[21]);
  if (![utime, stime, startTime, rssPages].every(Number.isFinite)) return null;
  return {
    state: rest[0] ?? "",
    jiffies: utime + stime,
    startTime,
    rssBytes: rssPages * PAGE_SIZE,
  };
}

// ---------------------------------------------------------------------------
// 采集器
// ---------------------------------------------------------------------------

interface PreviousSample {
  atMs: number;
  cpu: CpuTimes | null;
  net: Map<string, NetCounters>;
  /** key 为 `${pid}:${startTime}`，避免 PID 复用让新进程继承旧进程的 jiffies 产生尖峰 */
  procs: Map<string, number>;
}

export function resolveHostMetricsOptions(
  env: NodeJS.ProcessEnv = process.env,
  overrides: Partial<HostMetricsOptions> = {},
): HostMetricsOptions {
  const top = Number(env.HOST_METRICS_TOP_PROCESSES);
  return {
    procRoot: env.HOST_METRICS_PROC_ROOT || "/proc",
    rootFs: env.HOST_METRICS_ROOT_FS || "/",
    diskMounts: csv(env.HOST_METRICS_DISK_MOUNTS),
    netIfaces: csv(env.HOST_METRICS_NET_IFACES),
    topProcesses: Number.isFinite(top) && top >= 0 ? Math.min(10, Math.trunc(top)) : 5,
    platform: process.platform,
    ...overrides,
  };
}

export interface HostMetricsCollector {
  sample(): Promise<HostMetricsSample>;
  readonly options: HostMetricsOptions;
}

/**
 * 创建采集器。增量状态存在闭包里，所以**采集器必须跨调度周期存活**：
 * 每次采集都新建一个的话，cpuPct 和网速会永远是 `null`。
 */
export function createHostMetricsCollector(
  overrides: Partial<HostMetricsOptions> = {},
): HostMetricsCollector {
  // 配置只在这里读一次，不在模块作用域读，便于测试注入。
  const options = resolveHostMetricsOptions(process.env, overrides);
  const isLinux = options.platform === "linux";
  let previous: PreviousSample | null = null;

  const procPath = (...parts: string[]) => path.join(options.procRoot, ...parts);
  const hostPath = (mount: string) =>
    options.rootFs === "/" ? mount : path.join(options.rootFs, mount);

  async function readProc(...parts: string[]): Promise<string | null> {
    return safe(() => readFile(procPath(...parts), "utf8"));
  }

  async function collectDisks(): Promise<DiskUsage[]> {
    const mounts: Array<{ mount: string; fsType: string }> = [];
    if (options.diskMounts.length > 0) {
      for (const mount of options.diskMounts) mounts.push({ mount, fsType: "" });
    } else if (isLinux) {
      const text = await readProc("self", "mounts");
      const seen = new Set<string>();
      for (const line of (text ?? "").split("\n")) {
        const [, mount, fsType] = line.split(/\s+/);
        if (!mount || !fsType || !REAL_FILESYSTEMS.has(fsType)) continue;
        if (seen.has(mount)) continue;
        seen.add(mount);
        mounts.push({ mount, fsType });
      }
      if (mounts.length === 0) mounts.push({ mount: "/", fsType: "" });
    } else {
      // 非 Linux 只看根文件系统；挂载点写 "/"，实际 statfs 路径由 rootFs 前缀决定。
      mounts.push({ mount: "/", fsType: "" });
    }

    const disks: DiskUsage[] = [];
    for (const entry of mounts.slice(0, MAX_DISKS)) {
      const fs = await safe(() => statfs(hostPath(entry.mount)));
      if (!fs) continue;
      const totalBytes = fs.blocks * fs.bsize;
      const freeBytes = fs.bavail * fs.bsize;
      if (!(totalBytes > 0)) continue;
      // 用 df 口径：保留块既不算已用也不算可用，否则 root 能写的空间会被算成已满。
      const usedBytes = (fs.blocks - fs.bfree) * fs.bsize;
      const denominator = usedBytes + freeBytes;
      disks.push({
        mount: entry.mount,
        fsType: entry.fsType,
        totalBytes,
        freeBytes,
        usedPct: denominator > 0 ? clampPct((100 * usedBytes) / denominator) : 0,
      });
    }
    return disks;
  }

  function wantIface(iface: string): boolean {
    if (options.netIfaces.length > 0) return options.netIfaces.includes(iface);
    return !VIRTUAL_IFACE_PREFIXES.some((prefix) => iface.startsWith(prefix));
  }

  async function collectProcesses(
    elapsedSec: number | null,
  ): Promise<{ list: ProcessInfo[]; scanned: Map<string, number>; total: number | null }> {
    const scanned = new Map<string, number>();
    if (!isLinux) return { list: [], scanned, total: null };
    const entries = await safe(() => readdir(options.procRoot));
    if (!entries) return { list: [], scanned, total: null };
    const pids = entries.filter((name) => /^\d+$/.test(name)).slice(0, MAX_PID_SCAN);
    const total = pids.length;
    if (options.topProcesses === 0) return { list: [], scanned, total };

    const list: ProcessInfo[] = [];
    for (const pid of pids) {
      // 进程随时可能退出，单个 ENOENT 不能影响整轮采集。
      const stat = await safe(() => readFile(procPath(pid, "stat"), "utf8"));
      if (!stat) continue;
      const parsed = parseProcPidStat(stat);
      if (!parsed) continue;
      // 名字只取 comm。绝不读 /proc/<pid>/cmdline —— 命令行常含令牌和密码。
      const comm = await safe(() => readFile(procPath(pid, "comm"), "utf8"));
      const key = `${pid}:${parsed.startTime}`;
      scanned.set(key, parsed.jiffies);
      const before = previous?.procs.get(key);
      let cpuPct: number | null = null;
      if (before !== undefined && elapsedSec !== null && parsed.jiffies >= before) {
        cpuPct = clampPct((100 * (parsed.jiffies - before)) / (USER_HZ * elapsedSec));
      }
      list.push({
        pid: Number(pid),
        name: (comm ?? "").trim().slice(0, 64),
        cpuPct,
        rssBytes: parsed.rssBytes,
      });
    }
    // 首轮所有 cpuPct 都是 null，此时退回按内存排序，至少能看出谁占内存。
    list.sort((a, b) => (b.cpuPct ?? -1) - (a.cpuPct ?? -1) || (b.rssBytes ?? 0) - (a.rssBytes ?? 0));
    return { list: list.slice(0, options.topProcesses), scanned, total };
  }

  async function sample(): Promise<HostMetricsSample> {
    const nowMs = Date.now();
    let elapsedSec: number | null = null;
    if (previous) {
      const seconds = (nowMs - previous.atMs) / 1000;
      // 挂起过久时增量没有意义，这一轮重新播种基线。
      if (seconds > 0 && seconds <= MAX_ELAPSED_SEC) elapsedSec = seconds;
    }

    const cpuText = isLinux ? await readProc("stat") : null;
    const cpu = cpuText ? parseProcStatCpu(cpuText) : null;
    let cpuPct: number | null = null;
    let cpuIowaitPct: number | null = null;
    if (cpu && previous?.cpu && elapsedSec !== null) {
      const computed = computeCpuPct(previous.cpu, cpu);
      if (computed) {
        cpuPct = computed.cpuPct;
        cpuIowaitPct = computed.iowaitPct;
      }
    }

    const memText = isLinux ? await readProc("meminfo") : null;
    const mem: MemInfo = memText
      ? parseMeminfo(memText)
      : {
          memTotalBytes: os.totalmem() || null,
          memAvailableBytes: os.freemem() || null,
          swapTotalBytes: null,
          swapUsedBytes: null,
        };
    const memUsedPct =
      mem.memTotalBytes && mem.memTotalBytes > 0 && mem.memAvailableBytes !== null
        ? clampPct(100 * (1 - mem.memAvailableBytes / mem.memTotalBytes))
        : null;

    const loadText = isLinux ? await readProc("loadavg") : null;
    let load: LoadAvg = { load1: null, load5: null, load15: null, procsRunning: null, procsTotal: null };
    if (loadText) {
      load = parseLoadAvg(loadText);
    } else if (options.platform !== "win32") {
      // os.loadavg() 在 Windows 上恒为 [0,0,0]，存进去就是「机器完全空闲」的谎话。
      const [l1, l5, l15] = os.loadavg();
      load = { load1: l1, load5: l5, load15: l15, procsRunning: null, procsTotal: null };
    }

    const netText = isLinux ? await readProc("net", "dev") : null;
    const netCounters = netText ? parseNetDev(netText) : new Map<string, NetCounters>();
    const netInterfaces: NetInterfaceRate[] = [];
    for (const [iface, counters] of netCounters) {
      if (!wantIface(iface)) continue;
      const before = previous?.net.get(iface);
      if (!before || elapsedSec === null) continue;
      const rx = computeRate(before.rx, counters.rx, elapsedSec);
      const tx = computeRate(before.tx, counters.tx, elapsedSec);
      if (rx === null || tx === null) continue;
      netInterfaces.push({ iface, rxBytesPerSec: rx, txBytesPerSec: tx });
    }
    const netRxBytesPerSec =
      netInterfaces.length > 0 ? netInterfaces.reduce((s, n) => s + n.rxBytesPerSec, 0) : null;
    const netTxBytesPerSec =
      netInterfaces.length > 0 ? netInterfaces.reduce((s, n) => s + n.txBytesPerSec, 0) : null;

    const disks = await collectDisks();
    const diskMaxUsedPct = disks.length > 0 ? Math.max(...disks.map((d) => d.usedPct)) : null;

    const procs = await collectProcesses(elapsedSec);

    const uptimeText = isLinux ? await readProc("uptime") : null;
    const uptimeFromProc = uptimeText ? Number(uptimeText.trim().split(/\s+/)[0]) : NaN;
    const uptimeSec = Number.isFinite(uptimeFromProc)
      ? Math.trunc(uptimeFromProc)
      : Math.trunc(os.uptime()) || null;

    previous = {
      atMs: nowMs,
      cpu,
      net: netCounters,
      procs: procs.scanned,
    };

    return {
      platform: options.platform,
      intervalSec: elapsedSec === null ? null : Math.round(elapsedSec),
      cpuPct,
      cpuIowaitPct,
      cpuCount: os.cpus().length || null,
      load1: load.load1,
      load5: load.load5,
      load15: load.load15,
      memTotalBytes: mem.memTotalBytes,
      memAvailableBytes: mem.memAvailableBytes,
      memUsedPct,
      swapTotalBytes: mem.swapTotalBytes,
      swapUsedBytes: mem.swapUsedBytes,
      diskMaxUsedPct,
      disks,
      netRxBytesPerSec,
      netTxBytesPerSec,
      netInterfaces,
      // 进程列表来自 readdir，和它同源的计数才对得上；扫描被关掉时退回 loadavg。
      procsTotal: procs.total ?? load.procsTotal,
      procsRunning: load.procsRunning,
      topProcesses: procs.list,
      uptimeSec,
    };
  }

  return { sample, options };
}
