import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
  computeCpuPct,
  computeRate,
  createHostMetricsCollector,
  parseLoadAvg,
  parseMeminfo,
  parseNetDev,
  parseProcPidStat,
  parseProcStatCpu,
} from "@/lib/host/metrics";

test("parseProcStatCpu: 聚合首行，idle 与 iowait 分开", () => {
  const cpu = parseProcStatCpu("cpu  100 20 30 900 40 0 5 0 0 0\ncpu0 1 1 1 1 1 0 0 0 0 0\n");
  assert.deepEqual(cpu, { idle: 900, iowait: 40, total: 1095 });
});

test("parseProcStatCpu: 没有 cpu 行或全零时返回 null", () => {
  assert.equal(parseProcStatCpu("intr 1 2 3\n"), null);
  assert.equal(parseProcStatCpu("cpu  0 0 0 0\n"), null);
});

test("computeCpuPct: 正常增量按 idle+iowait 计算并钳制", () => {
  const out = computeCpuPct({ idle: 900, iowait: 40, total: 1000 }, { idle: 940, iowait: 60, total: 1100 });
  assert.ok(out);
  // Δtotal=100，Δ(idle+iowait)=60 → 40% 使用率，iowait 占 20%
  assert.equal(out.cpuPct, 40);
  assert.equal(out.iowaitPct, 20);
});

test("computeCpuPct: 计数器回绕或时间未推进时返回 null 而不是 0", () => {
  const wrapped = computeCpuPct({ idle: 900, iowait: 0, total: 1000 }, { idle: 10, iowait: 0, total: 20 });
  assert.equal(wrapped, null);
  const same = computeCpuPct({ idle: 1, iowait: 0, total: 10 }, { idle: 1, iowait: 0, total: 10 });
  assert.equal(same, null);
});

test("computeRate: 回绕与非法耗时返回 null", () => {
  assert.equal(computeRate(1000, 3000, 2), 1000);
  assert.equal(computeRate(3000, 1000, 2), null, "计数器回绕必须是 null");
  assert.equal(computeRate(1000, 3000, 0), null);
  assert.equal(computeRate(1000, 3000, -5), null);
});

test("parseMeminfo: kB 换算为字节，swap 已用由总量减可用", () => {
  const mem = parseMeminfo(
    ["MemTotal:       2048 kB", "MemFree:         256 kB", "MemAvailable:   1024 kB", "SwapTotal:      1000 kB", "SwapFree:        400 kB"].join("\n"),
  );
  assert.equal(mem.memTotalBytes, 2048 * 1024);
  assert.equal(mem.memAvailableBytes, 1024 * 1024);
  assert.equal(mem.swapTotalBytes, 1000 * 1024);
  assert.equal(mem.swapUsedBytes, 600 * 1024);
});

test("parseMeminfo: 老内核缺 MemAvailable 时回退 MemFree+Buffers+Cached", () => {
  const mem = parseMeminfo(
    ["MemTotal:       2048 kB", "MemFree:         256 kB", "Buffers:          64 kB", "Cached:          128 kB"].join("\n"),
  );
  assert.equal(mem.memAvailableBytes, (256 + 64 + 128) * 1024);
  assert.equal(mem.swapTotalBytes, null);
  assert.equal(mem.swapUsedBytes, null);
});

test("parseLoadAvg: 解析三个负载和 running/total", () => {
  const load = parseLoadAvg("0.12 0.20 0.18 2/214 31337\n");
  assert.deepEqual(load, { load1: 0.12, load5: 0.2, load15: 0.18, procsRunning: 2, procsTotal: 214 });
});

test("parseNetDev: rx 在第 1 列、tx 在第 9 列", () => {
  const out = parseNetDev(
    [
      "Inter-|   Receive                                                |  Transmit",
      " face |bytes    packets errs drop fifo frame compressed multicast|bytes    packets errs drop fifo colls carrier compressed",
      "    lo:  123  1 0 0 0 0 0 0  456  2 0 0 0 0 0 0",
      "  eth0: 7000 10 0 0 0 0 0 0 8000 20 0 0 0 0 0 0",
    ].join("\n"),
  );
  assert.deepEqual(out.get("eth0"), { rx: 7000, tx: 8000 });
  assert.deepEqual(out.get("lo"), { rx: 123, tx: 456 });
});

test("parseProcPidStat: 进程名含空格和括号时按最后一个 ) 定位字段", () => {
  // 字段 3 起：state=S，utime(14)=120，stime(15)=30，starttime(22)=9999，rss(24)=100 页
  const rest = [
    "S", "1", "1", "1", "0", "-1", "4194304", "500", "0", "0", "0",
    "120", "30", "5", "5", "20", "0", "1", "0",
    "9999", "12345678",
    "100",
  ].join(" ");
  const stat = parseProcPidStat(`1234 (my (weird) proc) ${rest} 0 0 0`);
  assert.ok(stat);
  assert.equal(stat.state, "S");
  assert.equal(stat.jiffies, 150);
  assert.equal(stat.startTime, 9999);
  assert.equal(stat.rssBytes, 100 * 4096);
});

test("parseProcPidStat: 字段不足时返回 null", () => {
  assert.equal(parseProcPidStat("1 (init) S 0 0"), null);
  assert.equal(parseProcPidStat("garbage"), null);
});

// ---------------------------------------------------------------------------
// 假 procfs 集成用例：在任何平台上都能跑
// ---------------------------------------------------------------------------

/** cmdline 的字段分隔符。用 fromCharCode 构造，免得测试文件本身变成二进制文件。 */
const NUL = String.fromCharCode(0);

function pidStat(jiffies: number): string {
  const rest = [
    "S", "1", "1", "1", "0", "-1", "4194304", "500", "0", "0", "0",
    String(jiffies), "0", "5", "5", "20", "0", "1", "0",
    "9999", "12345678",
    "100",
  ].join(" ");
  return `1234 (nginx) ${rest} 0 0 0\n`;
}

function writeProcFs(root: string, opts: { cpuTotal: number; cpuIdle: number; net: number; jiffies: number }) {
  writeFileSync(path.join(root, "stat"), `cpu  ${opts.cpuTotal - opts.cpuIdle} 0 0 ${opts.cpuIdle} 0 0 0 0 0 0\n`);
  writeFileSync(path.join(root, "meminfo"), "MemTotal: 2048 kB\nMemAvailable: 512 kB\nSwapTotal: 0 kB\nSwapFree: 0 kB\n");
  writeFileSync(path.join(root, "loadavg"), "0.50 0.40 0.30 2/214 31337\n");
  writeFileSync(path.join(root, "uptime"), "123456.78 987654.32\n");
  mkdirSync(path.join(root, "net"), { recursive: true });
  writeFileSync(
    path.join(root, "net", "dev"),
    [
      "Inter-|   Receive                                                |  Transmit",
      " face |bytes    packets errs drop fifo frame compressed multicast|bytes    packets",
      `  eth0: ${opts.net} 10 0 0 0 0 0 0 ${opts.net} 20 0 0 0 0 0 0`,
      "    lo: 999999 1 0 0 0 0 0 0 999999 1 0 0 0 0 0 0",
    ].join("\n"),
  );
  mkdirSync(path.join(root, "1234"), { recursive: true });
  writeFileSync(path.join(root, "1234", "stat"), pidStat(opts.jiffies));
  writeFileSync(path.join(root, "1234", "comm"), "nginx\n");
  // 真实机器上是有 cmdline 的，而且里面就是会带密码。采集器必须永远不读它。
  writeFileSync(path.join(root, "1234", "cmdline"), `nginx${NUL}--password=hunter2${NUL}`);
}

function fakeCollector(root: string) {
  return createHostMetricsCollector({
    platform: "linux",
    procRoot: root,
    // 挂载点用 "/"，经 rootFs 前缀后落到临时目录，和容器里挂 /hostfs 的走法一致。
    rootFs: tmpdir(),
    diskMounts: ["/"],
    netIfaces: [],
    topProcesses: 5,
  });
}

test("采集器：首份样本的 CPU 与网速必须是 null，不能是 0", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "procfs-"));
  try {
    writeProcFs(root, { cpuTotal: 1000, cpuIdle: 900, net: 1000, jiffies: 100 });
    const first = await fakeCollector(root).sample();

    assert.equal(first.cpuPct, null, "首份样本没有增量基线，CPU 必须为 null");
    assert.notEqual(first.cpuPct, 0, "null 绝不能退化成 0，否则图上和「机器很闲」一样");
    assert.equal(first.cpuIowaitPct, null);
    assert.equal(first.netRxBytesPerSec, null);
    assert.equal(first.netTxBytesPerSec, null);
    assert.equal(first.intervalSec, null);
    // 非增量字段第一轮就该有值
    assert.equal(first.load1, 0.5);
    assert.equal(first.memTotalBytes, 2048 * 1024);
    assert.equal(first.memUsedPct, 75);
    assert.equal(first.uptimeSec, 123456);
    assert.equal(first.procsRunning, 2);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("采集器：第二份样本产出 CPU、网速和进程 CPU", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "procfs-"));
  try {
    writeProcFs(root, { cpuTotal: 1000, cpuIdle: 900, net: 1000, jiffies: 100 });
    const collector = fakeCollector(root);
    await collector.sample();

    await new Promise((resolve) => setTimeout(resolve, 1100));
    writeProcFs(root, { cpuTotal: 2000, cpuIdle: 1500, net: 3000, jiffies: 150 });
    const second = await collector.sample();

    // Δtotal=1000，Δidle=600 → 40%
    assert.equal(second.cpuPct, 40);
    assert.ok(second.intervalSec !== null && second.intervalSec >= 1);
    assert.ok((second.netRxBytesPerSec ?? 0) > 0, "第二份样本必须有网速");
    assert.equal(second.netInterfaces.length, 1, "lo 必须被排除");
    assert.equal(second.netInterfaces[0].iface, "eth0");
    assert.equal(second.topProcesses.length, 1);
    assert.equal(second.topProcesses[0].name, "nginx");
    assert.ok((second.topProcesses[0].cpuPct ?? -1) >= 0, "进程 CPU 在第二轮应有值");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("采集器：网卡计数器回绕时网速回到 null", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "procfs-"));
  try {
    writeProcFs(root, { cpuTotal: 1000, cpuIdle: 900, net: 900000, jiffies: 100 });
    const collector = fakeCollector(root);
    await collector.sample();

    await new Promise((resolve) => setTimeout(resolve, 1100));
    // 网卡 down/up 或重启后计数器归零
    writeProcFs(root, { cpuTotal: 2000, cpuIdle: 1500, net: 10, jiffies: 150 });
    const second = await collector.sample();

    assert.equal(second.netRxBytesPerSec, null, "回绕必须是 null 而不是负数或 0");
    assert.equal(second.netInterfaces.length, 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("采集器：绝不采集命令行参数", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "procfs-"));
  try {
    writeProcFs(root, { cpuTotal: 1000, cpuIdle: 900, net: 1000, jiffies: 100 });
    const sample = await fakeCollector(root).sample();
    const serialized = JSON.stringify(sample);
    assert.equal(serialized.includes("hunter2"), false, "样本中不得出现命令行里的密码");
    assert.equal(serialized.includes("--password"), false);
    assert.equal(sample.topProcesses[0].name, "nginx");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("采集器源码不得引用 cmdline", () => {
  // 挡住未来「顺手把命令行也采上，排查更方便」这类改动。
  const source = readFileSync(new URL("../src/lib/host/metrics.ts", import.meta.url), "utf8");
  const code = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  assert.equal(/cmdline/i.test(code), false, "采集器不得读取 /proc/<pid>/cmdline");
  assert.equal(/\/environ/i.test(code), false, "采集器不得读取进程环境变量");
});

test("采集器：非 Linux 平台降级但不抛异常，负载为 null", async () => {
  const collector = createHostMetricsCollector({
    platform: "win32",
    procRoot: path.join(tmpdir(), "nonexistent-procfs"),
    rootFs: tmpdir(),
    diskMounts: [],
    netIfaces: [],
    topProcesses: 5,
  });
  const sample = await collector.sample();

  // os.loadavg() 在 Windows 上恒为 [0,0,0]，那是「机器完全空闲」的谎话
  assert.equal(sample.load1, null);
  assert.equal(sample.load5, null);
  assert.equal(sample.load15, null);
  assert.equal(sample.cpuPct, null);
  assert.equal(sample.procsRunning, null);
  assert.deepEqual(sample.topProcesses, []);
  assert.equal(sample.platform, "win32");
  // 跨平台能拿到的部分必须仍然有值
  assert.ok((sample.cpuCount ?? 0) > 0);
  assert.ok((sample.memTotalBytes ?? 0) > 0);
  assert.ok(sample.disks.length > 0, "根文件系统用量应可用");
  assert.ok((sample.uptimeSec ?? 0) > 0);
});
