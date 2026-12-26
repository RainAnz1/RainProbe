/** 单项失败后继续取任务，等所有执行中的任务结束再报告本轮失败。 */
export async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  const failures: string[] = [];
  let next = 0;
  const workerCount = Math.max(1, Math.min(limit, items.length));
  const workers = Array.from({ length: workerCount }, async () => {
    while (next < items.length) {
      const idx = next++;
      const item = items[idx];
      try {
        results[idx] = await fn(item);
      } catch {
        // 数据库异常可能含 SQL 参数，任务状态和日志只保留目标编号或序号。
        const id = typeof item === "object" && item !== null && "id" in item ? item.id : null;
        failures.push(typeof id === "number" && Number.isSafeInteger(id) ? `#${id}` : `第 ${idx + 1} 项`);
      }
    }
  });
  await Promise.all(workers);
  if (failures.length) {
    const sample = failures.slice(0, 3).join("、") + (failures.length > 3 ? " 等" : "");
    throw new AggregateError(failures, `${items.length} 个目标中有 ${failures.length} 个处理失败（${sample}）`);
  }
  return results;
}
