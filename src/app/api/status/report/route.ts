import { getStatusPageConfig, getStatusPageReport, type SlaReportPeriod } from "@/lib/status-page";

export const dynamic = "force-dynamic";

const VALID_PERIODS = new Set<SlaReportPeriod>(["7d", "30d", "90d"]);

export async function GET(req: Request) {
  const config = await getStatusPageConfig();
  if (!config.enabled) {
    return Response.json({ error: "状态页未启用" }, { status: 404 });
  }

  const { searchParams } = new URL(req.url);
  const raw = searchParams.get("period") ?? "30d";
  if (!VALID_PERIODS.has(raw as SlaReportPeriod)) {
    return Response.json({ error: "period 只能是 7d / 30d / 90d" }, { status: 400 });
  }

  const report = await getStatusPageReport(raw as SlaReportPeriod);
  return Response.json(
    { title: config.title, ...report },
    { headers: { "Cache-Control": "no-store" } },
  );
}
