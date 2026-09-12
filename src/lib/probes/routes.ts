const API = "https://check-host.net";
const CHINA_NODE_RE = /^(cn\d*|china)\./i;

export interface ThirdPartySample {
  node: string;
  ok: boolean;
  avgLatencyMs: number | null;
  samples: Array<{ latencyMs: number; ip: string }>;
  error?: string;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * 通过 check-host.net 公共 API 从中国节点 ping 目标。
 * 免费公共服务，结果仅作参考：节点不保证在线，也不对应具体运营商（电信/联通/移动）。
 */
export async function thirdPartyPing(host: string, waitMs = 10_000): Promise<ThirdPartySample[]> {
  const submitRes = await fetch(
    `${API}/check-ping?host=${encodeURIComponent(host)}&max_nodes=25`,
    {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(15_000),
    },
  );
  if (!submitRes.ok) {
    throw new Error(`check-host submit HTTP ${submitRes.status}`);
  }
  const submit = (await submitRes.json()) as {
    request_id?: string;
    nodes?: Record<string, unknown>;
  };
  if (!submit.request_id) {
    throw new Error("check-host 未返回 request_id");
  }

  await sleep(waitMs);

  const resultRes = await fetch(`${API}/check-result/${submit.request_id}`, {
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(15_000),
  });
  if (!resultRes.ok) {
    throw new Error(`check-host result HTTP ${resultRes.status}`);
  }
  const result = (await resultRes.json()) as Record<string, unknown>;

  const out: ThirdPartySample[] = [];
  for (const node of Object.keys(submit.nodes ?? {})) {
    if (!CHINA_NODE_RE.test(node)) continue;
    const entries = result[node];
    if (!Array.isArray(entries)) continue;

    const samples: Array<{ latencyMs: number; ip: string }> = [];
    for (const entry of entries) {
      if (Array.isArray(entry) && entry[0] === 1 && typeof entry[1] === "number") {
        samples.push({
          latencyMs: Math.round(Number(entry[1]) * 1000),
          ip: typeof entry[2] === "string" ? entry[2] : "",
        });
      }
    }
    out.push({
      node,
      ok: samples.length > 0,
      avgLatencyMs: samples.length
        ? Math.round(samples.reduce((s, x) => s + x.latencyMs, 0) / samples.length)
        : null,
      samples,
    });
  }
  return out;
}
