import { eq } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { thirdPartyPing } from "@/lib/probes/routes";

/** 每 6 小时通过第三方公共接口获取一次中国节点延迟（实验性，失败静默跳过） */
export async function runRoutesCycle(): Promise<void> {
  const list = db
    .select()
    .from(schema.targets)
    .where(eq(schema.targets.enabled, true))
    .all();

  for (const target of list) {
    try {
      const samples = await thirdPartyPing(target.host);
      const ts = Math.floor(Date.now() / 1000);
      for (const s of samples) {
        db.insert(schema.routeChecks)
          .values({
            targetId: target.id,
            ts,
            isp: "中国节点·参考",
            node: s.node,
            method: "ping",
            ok: s.ok,
            avgLatencyMs: s.avgLatencyMs,
            resultJson: JSON.stringify({ samples: s.samples }),
          })
          .run();
      }
    } catch (err) {
      console.warn(
        `[routes] ${target.host} 第三方探测失败，跳过:`,
        err instanceof Error ? err.message : err,
      );
    }
    // 控制对第三方接口的请求频率
    await new Promise((r) => setTimeout(r, 3000));
  }
}
