const API = "https://check-host.net";

/**
 * check-host.net 没有中国大陆节点（已实测节点列表），
 * 选取亚太节点作为「从中国方向访问」的最接近参考观察点。
 */
const PREFERRED_LOCATIONS = [
  "cn", "hk", "mo", "tw", "sg", "jp", "kr", "vn", "th", "my", "id", "ph", "in", "kz",
];
const MAINLAND_PRIORITY = ["cn", "hk", "mo", "tw"];
const MAX_NODES = 5;

const LOCATION_ZH: Record<string, string> = {
  cn: "中国大陆",
  hk: "香港",
  mo: "澳门",
  tw: "台湾",
  sg: "新加坡",
  jp: "日本",
  kr: "韩国",
  vn: "越南",
  th: "泰国",
  my: "马来西亚",
  id: "印尼",
  ph: "菲律宾",
  in: "印度",
  kz: "哈萨克斯坦",
};

export interface ThirdPartySample {
  node: string;
  /** 展示用位置标签，如「香港·Hong Kong」 */
  label: string;
  ok: boolean;
  avgLatencyMs: number | null;
  samples: Array<{ latencyMs: number; ip: string }>;
  error?: string;
}

interface NodeInfo {
  name: string;
  label: string;
  mainland: boolean;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

interface CheckHostNode {
  location?: [string, string, string];
}

async function selectNodes(): Promise<NodeInfo[]> {
  const res = await fetch(`${API}/nodes/hosts`, {
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) {
    throw new Error(`check-host nodes HTTP ${res.status}`);
  }
  const data = (await res.json()) as { nodes?: Record<string, CheckHostNode> };
  const picked: NodeInfo[] = [];
  for (const [name, info] of Object.entries(data.nodes ?? {})) {
    const loc = info.location;
    if (!Array.isArray(loc) || typeof loc[0] !== "string") continue;
    const cc = loc[0].toLowerCase();
    if (!PREFERRED_LOCATIONS.includes(cc)) continue;
    const zh = LOCATION_ZH[cc] ?? loc[1] ?? cc;
    // 城市与国家同名时（如香港）不重复展示
    const city =
      typeof loc[2] === "string" && loc[2].trim() && loc[2].trim() !== loc[1]
        ? `·${loc[2].trim()}`
        : "";
    picked.push({ name, label: `${zh}${city}`, mainland: MAINLAND_PRIORITY.includes(cc) });
  }
  picked.sort((a, b) => Number(b.mainland) - Number(a.mainland) || a.name.localeCompare(b.name));
  return picked.slice(0, MAX_NODES);
}

/**
 * 通过 check-host.net 公共 API 从亚太参考节点 ping 目标。
 * 免费公共服务，结果仅作参考：节点不保证在线，且不代表运营商（电信/联通/移动）真实链路。
 */
export async function thirdPartyPing(host: string, waitMs = 10_000): Promise<ThirdPartySample[]> {
  const nodes = await selectNodes();
  if (nodes.length === 0) {
    console.warn("[routes] check-host.net 未返回可用的亚太节点，本轮第三方探测跳过");
    return [];
  }

  const url = new URL(`${API}/check-ping`);
  url.searchParams.set("host", host);
  for (const n of nodes) {
    url.searchParams.append("node", n.name);
  }

  const submitRes = await fetch(url, {
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(15_000),
  });
  if (!submitRes.ok) {
    throw new Error(`check-host submit HTTP ${submitRes.status}`);
  }
  const submit = (await submitRes.json()) as { request_id?: string };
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
  for (const n of nodes) {
    const entries = result[n.name];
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
      node: n.name,
      label: n.label,
      ok: samples.length > 0,
      avgLatencyMs: samples.length
        ? Math.round(samples.reduce((s, x) => s + x.latencyMs, 0) / samples.length)
        : null,
      samples,
    });
  }
  return out;
}
