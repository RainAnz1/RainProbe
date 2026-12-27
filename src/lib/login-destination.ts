const dashboardPath = /^\/(?:targets(?:\/\d+(?:\/edit)?|\/new)|incidents|alerts|tags|system|security)$/;
const targetSections = new Set(["#reachability", "#quality", "#certificate"]);

/** 只传递后台允许的路径、目标页锚点和单个事件号，丢弃额外参数。 */
export function loginDestination(next: string | null, hash = ""): string {
  if (next?.startsWith("/incidents?")) {
    const ids = new URLSearchParams(next.slice("/incidents?".length)).getAll("id");
    const value = ids.length === 1 ? ids[0].trim().replace(/^#/, "") : "";
    const id = Number(value);
    return /^\d+$/.test(value) && Number.isSafeInteger(id) && id > 0 ? `/incidents?id=${id}` : "/incidents";
  }
  if (!next || !dashboardPath.test(next)) return "/";
  return /^\/targets\/\d+$/.test(next) && targetSections.has(hash) ? next + hash : next;
}
