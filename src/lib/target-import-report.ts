function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function readTargetFile(text: string) {
  try {
    return parseTargetFile(JSON.parse(text.replace(/^\uFEFF/, "")));
  } catch {
    return { error: "文件内容不是有效的 JSON，请检查格式。" } as const;
  }
}

export function parseTargetFile(data: unknown): { targets: unknown[] } | { error: string } {
  if (isObject(data) && data.version !== undefined && data.version !== 1) {
    return { error: "暂不支持此文件版本，请使用第 1 版导出文件。" };
  }
  const targets = isObject(data) ? data.targets : data;
  if (!Array.isArray(targets) || !targets.length) return { error: "文件中缺少非空的目标数组。" };
  if (targets.length > 500) return { error: "单次最多导入 500 个目标，请拆分文件。" };
  return { targets };
}

export type ImportReport = {
  created: number;
  failures: { index: number; name: string; error: string; original: unknown }[];
};

/** 只有每个序号都有唯一、明确的结果，才能安全地生成失败项文件。 */
export function targetImportReport(targets: unknown[], reply: unknown): ImportReport | null {
  if (!isObject(reply) || !Array.isArray(reply.results) || reply.results.length !== targets.length) return null;
  const seen = new Set<number>();
  const createdIds = new Set<number>();
  const failures: ImportReport["failures"] = [];
  for (const row of reply.results) {
    if (!isObject(row)) return null;
    const { index, id, error } = row;
    if (typeof index !== "number" || !Number.isInteger(index) || index < 0 || index >= targets.length || seen.has(index)) {
      return null;
    }
    seen.add(index);
    if (typeof id === "number" && Number.isSafeInteger(id) && id > 0 && error === undefined) {
      if (createdIds.has(id)) return null;
      createdIds.add(id);
      continue;
    }
    if (id !== undefined || typeof error !== "string" || !error.trim()) return null;
    const original = targets[index];
    const name = isObject(original) && typeof original.name === "string" ? original.name.trim() : "";
    failures.push({ index, name: name || "未命名", error, original });
  }
  const created = targets.length - failures.length;
  if (reply.ok !== undefined && reply.ok !== (failures.length === 0)) return null;
  if (reply.created !== created || reply.failed !== failures.length) return null;
  return { created, failures: failures.sort((a, b) => a.index - b.index) };
}

export function failedTargetsJson(report: ImportReport): string {
  return JSON.stringify({ version: 1, targets: report.failures.map((row) => row.original) }, null, 2);
}
