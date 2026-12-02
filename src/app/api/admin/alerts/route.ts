import { isAuthorizedMutation } from "@/lib/auth";
import {
  ALERT_CHANNELS,
  alertChannelStatuses,
  listAlertDeliveries,
  sendTestAlert,
  type AlertChannel,
} from "@/lib/alerts";

export const dynamic = "force-dynamic";

async function authorized(req: Request): Promise<Response | null> {
  return (await isAuthorizedMutation(req))
    ? null
    : Response.json({ error: "未授权" }, { status: 401 });
}

export async function GET(req: Request) {
  const denied = await authorized(req);
  if (denied) return denied;
  const channel = new URL(req.url).searchParams.get("channel");
  if (channel !== null && !ALERT_CHANNELS.includes(channel as AlertChannel)) {
    return Response.json({ error: "告警渠道无效" }, { status: 400 });
  }
  return Response.json({
    channels: alertChannelStatuses(),
    deliveries: await listAlertDeliveries(100, channel === null ? undefined : channel as AlertChannel),
  });
}

export async function POST(req: Request) {
  const denied = await authorized(req);
  if (denied) return denied;
  const body = (await req.json().catch(() => null)) as { channel?: unknown } | null;
  if (!body || typeof body.channel !== "string" || !ALERT_CHANNELS.includes(body.channel as AlertChannel)) {
    return Response.json({ error: "告警渠道无效" }, { status: 400 });
  }
  const channel = body.channel as AlertChannel;
  const status = alertChannelStatuses().find((item) => item.id === channel);
  if (!status?.ready) {
    return Response.json({ error: status?.detail ?? "渠道未配置" }, { status: 400 });
  }
  const result = await sendTestAlert(channel);
  return Response.json(
    { result },
    { status: result.status === "sent" ? 200 : 502 },
  );
}
