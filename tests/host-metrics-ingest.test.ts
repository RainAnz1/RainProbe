import assert from "node:assert/strict";
import { test } from "node:test";
import {
  HOST_METRICS_CLOCK_SKEW_LIMIT,
  jsonColumn,
  sanitizeDisks,
  sanitizeHostMetricsSample,
  sanitizeInterfaces,
  sanitizeProcesses,
} from "@/lib/host/ingest";

const NOW = 1_700_000_000;

function sanitize(raw: unknown, now = NOW) {
  return sanitizeHostMetricsSample(raw, "node-a", now);
}

function row(raw: unknown, now = NOW) {
  const result = sanitize(raw, now);
  assert.equal(result.ok, true, "样本应被接受");
  if (!result.ok) throw new Error("unreachable");
  return result.row;
}

test("入库校验：非对象形状被拒", () => {
  for (const bad of [null, undefined, 42, "x", [], true]) {
    const result = sanitize(bad);
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.reason, "invalid_shape");
  }
});

test("入库校验：时钟偏移超过 300 秒拒收，边界内接受", () => {
  const skewed = sanitize({ agentTs: NOW + HOST_METRICS_CLOCK_SKEW_LIMIT + 1 });
  assert.equal(skewed.ok, false);
  if (!skewed.ok) assert.equal(skewed.reason, "clock_skew");

  const behind = sanitize({ agentTs: NOW - HOST_METRICS_CLOCK_SKEW_LIMIT - 1 });
  assert.equal(behind.ok, false);

  assert.equal(sanitize({ agentTs: NOW + HOST_METRICS_CLOCK_SKEW_LIMIT }).ok, true);
  // 没有 agentTs 的样本不做偏移判断，直接接受
  assert.equal(sanitize({}).ok, true);
});

test("入库校验：ts 恒为服务端时间，agentTs 不入库", () => {
  const r = row({ agentTs: NOW - 120, cpuPct: 30 });
  assert.equal(r.ts, NOW, "ts 必须是服务端时间");
  assert.equal(r.nodeId, "node-a");
  assert.equal(JSON.stringify(r).includes(String(NOW - 120)), false);
});

test("入库校验：NaN / Infinity / 非数字一律变 null，不拒整条", () => {
  const r = row({
    cpuPct: Number.NaN,
    load1: Number.POSITIVE_INFINITY,
    cpuCount: "8",
    uptimeSec: null,
    memTotalBytes: 2048,
  });
  assert.equal(r.cpuPct, null);
  assert.equal(r.load1, null);
  assert.equal(r.cpuCount, null);
  assert.equal(r.uptimeSec, null);
  // 同一条样本里合法的字段仍然入库
  assert.equal(r.memTotalBytes, 2048);
});

test("入库校验：越界数值被钳制到合法区间", () => {
  const r = row({ cpuPct: 250, cpuIowaitPct: -30, memTotalBytes: -1 });
  assert.equal(r.cpuPct, 100);
  assert.equal(r.cpuIowaitPct, 0);
  assert.equal(r.memTotalBytes, 0);
});

test("入库校验：进程列表只保留四个 key，命令行字段全部被剥掉", () => {
  const procs = sanitizeProcesses([
    {
      pid: 1234,
      name: "nginx",
      cpuPct: 12.5,
      rssBytes: 4096,
      cmdline: "nginx --password=hunter2",
      args: ["--token=secret"],
      cmd: "/usr/sbin/nginx -c /etc/nginx.conf",
      exe: "/usr/sbin/nginx",
      environ: "AWS_SECRET_ACCESS_KEY=leak",
    },
  ]);
  assert.deepEqual(procs, [{ pid: 1234, name: "nginx", cpuPct: 12.5, rssBytes: 4096 }]);
  assert.deepEqual(Object.keys(procs[0]), ["pid", "name", "cpuPct", "rssBytes"]);

  // 整条样本走一遍，确认敏感内容进不了 JSON 列
  const r = row({
    topProcesses: [
      { pid: 1, name: "init", cmdline: "init --password=hunter2", environ: "TOKEN=leak" },
    ],
  });
  const json = r.topProcsJson ?? "";
  assert.equal(json.includes("hunter2"), false, "命令行内容不得入库");
  assert.equal(json.includes("cmdline"), false);
  assert.equal(json.includes("TOKEN"), false);
  assert.equal(json.includes("init"), true, "进程名本身应保留");
});

test("入库校验：超长进程名截断，控制字符被剥掉", () => {
  const procs = sanitizeProcesses([
    { pid: 1, name: "a".repeat(500) },
    { pid: 2, name: `we${String.fromCharCode(10)}ird${String.fromCharCode(0)}` },
    { pid: 3, name: "" },
    { pid: 4 },
    "not-an-object",
  ]);
  assert.equal(procs.length, 2, "空名字和非对象条目应被丢弃");
  assert.equal(procs[0].name.length, 64);
  assert.equal(procs[1].name, "weird");
});

test("入库校验：三个数组各自有上限", () => {
  const manyProcs = Array.from({ length: 50 }, (_, i) => ({ pid: i, name: `p${i}` }));
  assert.equal(sanitizeProcesses(manyProcs).length, 10);

  const manyDisks = Array.from({ length: 50 }, (_, i) => ({ mount: `/m${i}` }));
  assert.equal(sanitizeDisks(manyDisks).length, 16);

  const manyIfaces = Array.from({ length: 50 }, (_, i) => ({ iface: `eth${i}` }));
  assert.equal(sanitizeInterfaces(manyIfaces).length, 8);

  // 非数组输入退化为空列表，对应的 JSON 列为 null
  assert.deepEqual(sanitizeProcesses({ pid: 1 }), []);
  assert.equal(row({ topProcesses: "nope" }).topProcsJson, null);
});

test("入库校验：聚合值服务端重算，丢弃 agent 自报的结果", () => {
  const r = row({
    memTotalBytes: 1000,
    memAvailableBytes: 250,
    memUsedPct: 1, // agent 谎报「内存几乎没用」
    diskMaxUsedPct: 3, // agent 谎报「磁盘几乎是空的」
    disks: [
      { mount: "/", fsType: "ext4", totalBytes: 100, freeBytes: 10, usedPct: 90 },
      { mount: "/data", fsType: "ext4", totalBytes: 100, freeBytes: 60, usedPct: 40 },
    ],
  });
  assert.equal(r.memUsedPct, 75, "内存使用率必须由 total/available 重算");
  assert.equal(r.diskMaxUsedPct, 90, "磁盘最高使用率必须取净化后列表的最大值");
});

test("入库校验：缺少内存总量时使用率是 null 而不是 0", () => {
  assert.equal(row({ memAvailableBytes: 100 }).memUsedPct, null);
  assert.equal(row({ memTotalBytes: 0, memAvailableBytes: 0 }).memUsedPct, null);
  assert.equal(row({ disks: [] }).diskMaxUsedPct, null);
  // 挂载点存在但使用率缺失，同样不能编造 0
  assert.equal(row({ disks: [{ mount: "/" }] }).diskMaxUsedPct, null);
});

test("入库校验：JSON 列超长时置 null 而不是截断", () => {
  // 数组条数上限 + 64 字符文本上限已经把三个列框在 4 KiB 内，所以这里直接测底层守卫。
  const big = [{ note: "x".repeat(5000) }];
  assert.equal(jsonColumn(big), null, "超长必须整列置 null，半截 JSON 解析不出来");
  assert.equal(jsonColumn([{ a: 1 }]), '[{"a":1}]');
});

test("入库校验：满配的合法样本不会被体积规则误伤", () => {
  const bigDisks = Array.from({ length: 16 }, (_, i) => ({
    mount: `/${"m".repeat(60)}${i}`,
    fsType: "e".repeat(60),
    totalBytes: 1_000_000_000_000,
    freeBytes: 999_999_999_999,
    usedPct: 12.3456,
  }));
  const r = row({ cpuPct: 42, disks: bigDisks });
  assert.notEqual(r.disksJson, null, "16 个挂载点是合法上限，不该被丢列");
  assert.ok((r.disksJson ?? "").length <= 4096);
  assert.equal(JSON.parse(r.disksJson ?? "[]").length, 16);
  assert.equal(r.cpuPct, 42);
  assert.equal(r.diskMaxUsedPct, 12.3456);
});

test("入库校验：空数组产出 null 而不是 '[]'", () => {
  const r = row({ disks: [], netInterfaces: [], topProcesses: [] });
  assert.equal(r.disksJson, null);
  assert.equal(r.netJson, null);
  assert.equal(r.topProcsJson, null);
});

test("入库校验：网速与磁盘条目按白名单重建", () => {
  const ifaces = sanitizeInterfaces([
    { iface: "eth0", rxBytesPerSec: 1024, txBytesPerSec: 2048, macAddress: "de:ad:be:ef" },
    { rxBytesPerSec: 1 },
  ]);
  assert.deepEqual(ifaces, [{ iface: "eth0", rxBytesPerSec: 1024, txBytesPerSec: 2048 }]);

  const disks = sanitizeDisks([
    { mount: "/", fsType: "ext4", totalBytes: 10, freeBytes: 4, usedPct: 60, device: "/dev/sda1" },
    { fsType: "ext4" },
  ]);
  assert.deepEqual(disks, [
    { mount: "/", fsType: "ext4", totalBytes: 10, freeBytes: 4, usedPct: 60 },
  ]);
});

test("入库校验：网速缺失时保持 null，不退化成 0", () => {
  const r = row({ platform: "linux" });
  assert.equal(r.netRxBytesPerSec, null);
  assert.equal(r.netTxBytesPerSec, null);
  assert.equal(r.cpuPct, null);
  assert.equal(r.intervalSec, null);
  assert.equal(r.platform, "linux");
});
