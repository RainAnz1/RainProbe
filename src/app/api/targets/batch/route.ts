import { isAuthorizedMutation } from "@/lib/auth";
import { deleteTargets, replaceTargetTags, setTargetsEnabled, StaleSelection } from "@/lib/target-settings";
import { parseExpectedTagNames, parseIds } from "@/lib/validate";
import { StaleTag } from "@/lib/tags";

export const dynamic = "force-dynamic";

type BatchAction = { ids: number[]; selection?: ReadonlyMap<number, number> } & (
  | { action: "delete" | "enable" | "disable" }
  | { action: "setTags"; tagIds: number[]; expectedTagNames?: string[] }
);

function parseBatchBody(body: unknown): BatchAction | null {
  if (!body || typeof body !== "object") return null;
  const b = body as Record<string, unknown>;
  const action = b.action;
  const ids = parseIds(b.ids, 200);
  if (!ids?.length) return null;
  const revisions = b.settingsRevisions;
  let selection: Map<number, number> | undefined;
  if (revisions !== undefined) {
    if (!Array.isArray(b.ids) || ids.length !== b.ids.length ||
        !Array.isArray(revisions) || revisions.length !== ids.length ||
        !revisions.every((value) => Number.isSafeInteger(value) && value >= 0)) return null;
    selection = new Map(ids.map((id, index) => [id, revisions[index]]));
  }

  switch (action) {
    case "delete":
    case "enable":
    case "disable":
      return { action, ids, selection };
    case "setTags": {
      const tagIds = parseIds(b.tagIds, 20);
      if (!tagIds) return null;
      const expectedTagNames = parseExpectedTagNames(b.expectedTagNames, b.tagIds, tagIds.length);
      if (expectedTagNames === null) return null;
      return { action, ids, tagIds, selection, expectedTagNames };
    }
    default:
      return null;
  }
}

export async function POST(req: Request) {
  if (!(await isAuthorizedMutation(req))) {
    return Response.json({ error: "未授权" }, { status: 401 });
  }
  const body = await req.json().catch(() => null);
  const parsed = parseBatchBody(body);
  if (!parsed) {
    return Response.json({ error: "无效的批量操作参数" }, { status: 400 });
  }

  const { action, ids, selection } = parsed;
  try {
    const affected = action === "delete"
      ? await deleteTargets(ids, selection)
      : action === "setTags"
        ? await replaceTargetTags(ids, parsed.tagIds, selection, parsed.expectedTagNames)
        : await setTargetsEnabled(ids, action === "enable", selection);
    if (action === "setTags" && !affected) {
      return Response.json({ error: "部分目标或标签已不存在，请刷新后重新选择" }, { status: 404 });
    }
    return Response.json({ ok: true, affected });
  } catch (error) {
    if (error instanceof StaleTag) {
      return Response.json({ code: "STALE_TAG", error: "所选标签已改名或删除，本批未执行。请重新选择标签。" }, { status: 409 });
    }
    if (error instanceof StaleSelection) {
      return Response.json({ error: "所选目标已变更，本批未执行，请核对后重新选择。" }, { status: 409 });
    }
    throw error;
  }
}
