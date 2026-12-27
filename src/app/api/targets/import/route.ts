import { isAuthorizedMutation } from "@/lib/auth";
import { createTarget, TargetCommitUnknown } from "@/lib/create-target";
import { dbReady } from "@/lib/db";
import { validateTagName } from "@/lib/tags";
import { parseTargetFile } from "@/lib/target-import-report";
import { validateTargetInput } from "@/lib/validate";

export const dynamic = "force-dynamic";

type ImportResult = { index: number; id: number } | { index: number; error: string };

async function importTarget(raw: unknown, index: number): Promise<ImportResult> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { index, error: "目标必须是 JSON 对象" };
  }
  // 配置文件跨实例使用，只认标签名，不能将来源库的数字 ID 绑定到当前库。
  const parsed = validateTargetInput({ ...raw, tagId: null, tagIds: [], expectedTagNames: undefined });
  if (!parsed.ok) return { index, error: parsed.error };
  const tags = "tags" in raw ? raw.tags : [];
  if (!Array.isArray(tags)) return { index, error: "tags 必须是标签名称数组" };
  const names = new Set<string>();
  for (const tag of tags) {
    const checked = validateTagName(tag);
    if (!checked.ok) return { index, error: checked.error };
    names.add(checked.name);
    if (names.size > 20) return { index, error: "单个目标最多关联 20 个标签" };
  }
  return { index, id: await createTarget(parsed.value, [...names]) };
}

export async function POST(req: Request) {
  if (!(await isAuthorizedMutation(req))) {
    return Response.json({ error: "未授权" }, { status: 401 });
  }

  const file = parseTargetFile(await req.json().catch(() => null));
  if ("error" in file) return Response.json(file, { status: 400 });

  await dbReady;
  const results: ImportResult[] = [];
  for (const [index, target] of file.targets.entries()) {
    try {
      results.push(await importTarget(target, index));
    } catch (error) {
      if (error instanceof TargetCommitUnknown) {
        return Response.json({ error: "无法确认导入结果，请先核对目标列表，避免重复导入" }, { status: 503 });
      }
      // 数据库异常中可能包含主机、请求路径或 SQL 参数。
      results.push({ index, error: "保存失败，请检查数据库状态后重试" });
    }
  }
  const failed = results.filter((item) => "error" in item).length;
  return Response.json({
    ok: failed === 0, created: results.length - failed, failed, results,
  }, { status: failed === 0 ? 201 : 207 });
}
