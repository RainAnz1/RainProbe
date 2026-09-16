import { getStatusPageConfig, getStatusPageData } from "@/lib/status-page";

export const dynamic = "force-dynamic";

/**
 * 公开状态页数据接口，不需要任何鉴权。
 *
 * 只返回显式公开目标的对外名称、状态、可用率和生效中的公告；不包含 host、端口、
 * 证书细节或探测错误原文。新增字段前务必确认不会泄露部署信息。
 */
export async function GET() {
  const config = await getStatusPageConfig();
  if (!config.enabled) {
    return Response.json({ error: "状态页未启用" }, { status: 404 });
  }
  const data = await getStatusPageData();
  return Response.json(
    { title: config.title, description: config.description, ...data },
    { headers: { "Cache-Control": "no-store" } },
  );
}
