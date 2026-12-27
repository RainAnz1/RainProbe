import { isAuthorizedMutation } from "@/lib/auth";
import { changeTag, StaleTag, validateTagName } from "@/lib/tags";
import { parsePositiveId } from "@/lib/validate";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export async function PATCH(req: Request, ctx: Ctx) {
  return updateTag(req, ctx, "rename");
}

export async function DELETE(req: Request, ctx: Ctx) {
  return updateTag(req, ctx, "delete");
}

async function updateTag(req: Request, { params }: Ctx, action: "rename" | "delete") {
  if (!(await isAuthorizedMutation(req))) {
    return Response.json({ error: "未授权" }, { status: 401 });
  }
  const id = parsePositiveId((await params).id);
  if (id === null) return Response.json({ error: "invalid id" }, { status: 400 });
  // 兼容旧客户端的空 DELETE 请求体。损坏的 JSON 不能退回无条件删除。
  const text = await req.text();
  let body: Record<string, unknown>;
  try {
    body = text === "" ? {} : JSON.parse(text);
  } catch {
    return Response.json({ error: "标签请求格式无效" }, { status: 400 });
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return Response.json({ error: "标签请求格式无效" }, { status: 400 });
  }
  const { expectedName, expectedTargetCount } = body;
  let expected: { name: string; targetCount: number } | undefined;
  if (expectedName !== undefined || expectedTargetCount !== undefined) {
    // 旧版导入的名称可能不符合现在的规则，仍应允许按原值核对后删除或更正。
    if (typeof expectedName !== "string" ||
        typeof expectedTargetCount !== "number" || !Number.isSafeInteger(expectedTargetCount) || expectedTargetCount < 0) {
      return Response.json({ error: "请同时提供有效的原标签名称和关联目标数" }, { status: 400 });
    }
    expected = { name: expectedName, targetCount: expectedTargetCount };
  }
  let name: string | null = null;
  if (action === "rename") {
    const parsed = validateTagName(body.name);
    if (!parsed.ok) return Response.json({ error: parsed.error }, { status: 400 });
    name = parsed.name;
  }

  try {
    const affected = await changeTag(id, name, expected);
    if (affected === null) return Response.json({ error: "标签不存在" }, { status: 404 });
    return Response.json(action === "delete" ? { ok: true, detachedTargets: affected } : { ok: true });
  } catch (error) {
    if (error instanceof StaleTag) {
      return Response.json({
        code: "STALE_TAG",
        error: `标签名称或关联目标数已变化，未${action === "delete" ? "删除" : "重命名"}。请核对最新标签后再操作。`,
      }, { status: 409 });
    }
    const failure = error as { code?: string; cause?: { code?: string } };
    const code = failure?.code ?? failure?.cause?.code;
    if (code === "SQLITE_CONSTRAINT_UNIQUE" || code === "23505") {
      return Response.json({ error: "同名标签已存在" }, { status: 409 });
    }
    throw error;
  }
}
