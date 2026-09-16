import { getTargetsWithStatus, summarize } from "@/lib/queries";

export const dynamic = "force-dynamic";

export async function GET() {
  const rows = await getTargetsWithStatus();
  return Response.json({
    summary: summarize(rows),
    generatedAt: Math.floor(Date.now() / 1000),
  });
}
