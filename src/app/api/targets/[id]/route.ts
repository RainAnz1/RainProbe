import { and, eq } from "drizzle-orm";
import { db, dbReady, schema } from "@/lib/db";
import { isAuthorizedMutation } from "@/lib/auth";
import { getTargetById } from "@/lib/queries";
import { expectedSettingsRevision, parsePositiveId, validateTargetInput } from "@/lib/validate";
import { saveTargetSettings } from "@/lib/target-settings";
import { StaleTag } from "@/lib/tags";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

function staleTarget() {
  return Response.json({
    code: "STALE_TARGET", error: "目标已在其他页面修改，本次未保存。请核对最新配置后再编辑。",
  }, { status: 409 });
}

export async function PATCH(req: Request, { params }: Ctx) {
  if (!(await isAuthorizedMutation(req))) {
    return Response.json({ error: "未授权" }, { status: 401 });
  }
  const id = parsePositiveId((await params).id);
  if (id === null) {
    return Response.json({ error: "invalid id" }, { status: 400 });
  }
  const existing = await getTargetById(id);
  if (!existing) {
    return Response.json({ error: "目标不存在" }, { status: 404 });
  }
  const body = await req.json().catch(() => null);
  const parsed = validateTargetInput(body);
  if (!parsed.ok) {
    return Response.json({ error: parsed.error }, { status: 400 });
  }
  // 旧 API 客户端可省略此字段。表单必须使用加载时的版本，避免覆盖另一个窗口的修改。
  if (body.settingsRevision !== undefined && body.settingsRevision !== existing.settingsRevision) {
    return staleTarget();
  }
  try {
    if (!(await saveTargetSettings(existing, parsed.value))) {
      if (parsed.value.expectedTagNames) return staleTarget();
      return Response.json({ error: "目标或标签已变更，请刷新后重试" }, { status: 409 });
    }
  } catch (error) {
    if (error instanceof StaleTag) {
      return Response.json({ code: "STALE_TAG", error: "所选标签已改名或删除，请刷新标签后重新选择。" }, { status: 409 });
    }
    throw error;
  }
  return Response.json({ ok: true });
}

export async function DELETE(req: Request, { params }: Ctx) {
  if (!(await isAuthorizedMutation(req))) {
    return Response.json({ error: "未授权" }, { status: 401 });
  }
  const id = parsePositiveId((await params).id);
  if (id === null) {
    return Response.json({ error: "invalid id" }, { status: 400 });
  }
  const expected = expectedSettingsRevision(req);
  if (expected === null) return Response.json({ error: "配置版本无效" }, { status: 400 });
  await dbReady;
  const [deleted] = await db.delete(schema.targets).where(and(
    eq(schema.targets.id, id),
    expected === undefined ? undefined : eq(schema.targets.settingsRevision, expected),
  )).returning({ id: schema.targets.id });
  if (!deleted) {
    if (expected !== undefined && await getTargetById(id)) {
      return Response.json({ error: "目标已变更，未删除。请核对最新配置后再操作。" }, { status: 409 });
    }
    return Response.json({ error: "目标不存在" }, { status: 404 });
  }
  return Response.json({ ok: true });
}
