import { db, schema } from "@/lib/db";
import { createHostMetricsCollector, type HostMetricsSample } from "@/lib/host/metrics";

/**
 * 内置 worker 的本机指标采集。
 *
 * 模块级单例：CPU 使用率和网速都依赖上一份样本的计数器，采集器必须跨调度周期存活。
 * 每次任务都新建一个采集器的话，`cpu_pct` 和网速会永远是 NULL。
 */
const collector = createHostMetricsCollector();

/** 把采集结果转成一行待插入记录。`ts` 由调用方给出，永远是服务端时间。 */
export function hostMetricsRow(
  nodeId: string,
  ts: number,
  sample: HostMetricsSample,
): typeof schema.hostMetrics.$inferInsert {
  return {
    nodeId,
    ts,
    platform: sample.platform,
    intervalSec: sample.intervalSec,
    cpuPct: sample.cpuPct,
    cpuIowaitPct: sample.cpuIowaitPct,
    cpuCount: sample.cpuCount,
    load1: sample.load1,
    load5: sample.load5,
    load15: sample.load15,
    memTotalBytes: sample.memTotalBytes,
    memAvailableBytes: sample.memAvailableBytes,
    memUsedPct: sample.memUsedPct,
    swapTotalBytes: sample.swapTotalBytes,
    swapUsedBytes: sample.swapUsedBytes,
    diskMaxUsedPct: sample.diskMaxUsedPct,
    disksJson: sample.disks.length > 0 ? JSON.stringify(sample.disks) : null,
    netRxBytesPerSec: sample.netRxBytesPerSec,
    netTxBytesPerSec: sample.netTxBytesPerSec,
    netJson: sample.netInterfaces.length > 0 ? JSON.stringify(sample.netInterfaces) : null,
    procsTotal: sample.procsTotal,
    procsRunning: sample.procsRunning,
    topProcsJson: sample.topProcesses.length > 0 ? JSON.stringify(sample.topProcesses) : null,
    uptimeSec: sample.uptimeSec,
  };
}

/**
 * 预热：只取样、不落库。
 * 采集器需要两份样本才能算出增量，预热之后第一条入库记录就带真实的 CPU 和网速。
 */
export async function primeHostMetrics(): Promise<void> {
  await collector.sample();
}

/** 每分钟采集一次本机资源并落库到内置节点。 */
export async function runHostMetricsCycle(): Promise<void> {
  const sample = await collector.sample();
  const ts = Math.floor(Date.now() / 1000);
  await db.insert(schema.hostMetrics).values(hostMetricsRow("__local__", ts, sample));
}
