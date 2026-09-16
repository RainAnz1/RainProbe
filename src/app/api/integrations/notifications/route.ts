import {
  authorizeIntegration,
  latestNotificationId,
  listNotifications,
} from "@/lib/notify-bot";

export const dynamic = "force-dynamic";

/**
 * 外部通知机器人的拉取接口。
 *
 * 鉴权**只**依赖 `ALERT_BOT_PULL_TOKEN`：本接口载荷含主机、端口和探测错误原文，
 * 而 `isAuthorizedMutation()` 在 `AUTH_ENABLED=false` 时对所有人放行，不能用来保护它。
 * 未配置该令牌时整体返回 404，功能默认关闭。
 *
 * 用法：`GET /api/integrations/notifications?since=<上次的 nextCursor>&limit=<1..200>`
 * 首次接入可用 `?since=latest` 跳过历史，只消费新事件。
 */
export async function GET(req: Request) {
  const auth = authorizeIntegration(req);
  if (auth === "disabled") return new Response("Not Found", { status: 404 });
  if (auth === "unauthorized") return Response.json({ error: "未授权" }, { status: 401 });

  const url = new URL(req.url);
  const sinceParam = url.searchParams.get("since") ?? "0";
  const limitParam = url.searchParams.get("limit");

  if (sinceParam === "latest") {
    return Response.json({
      notifications: [],
      nextCursor: await latestNotificationId(),
      serverTime: Math.floor(Date.now() / 1000),
    });
  }

  const since = Number(sinceParam);
  if (!Number.isFinite(since) || since < 0) {
    return Response.json({ error: "since 参数无效" }, { status: 400 });
  }
  const limit = limitParam === null ? 50 : Number(limitParam);
  if (!Number.isFinite(limit)) {
    return Response.json({ error: "limit 参数无效" }, { status: 400 });
  }

  const { notifications, nextCursor } = await listNotifications(since, limit);
  return Response.json({
    notifications: notifications.map((item) => item.payload),
    nextCursor,
    serverTime: Math.floor(Date.now() / 1000),
  });
}
