export function httpSchemeForPort(port: number): "http" | "https" {
  return port === 443 || port === 8443 || port === 9443 ? "https" : "http";
}

/** 仅供新建表单推荐。编辑已有目标或手动选择后始终尊重用户的开关。 */
export function suggestSslMonitor(method: "tcp" | "icmp" | "http", port: number, scheme: "auto" | "http" | "https") {
  if (method === "icmp") return false;
  if (method === "tcp") return port === 443 || port === 8443;
  return (scheme === "auto" ? httpSchemeForPort(port) : scheme) === "https";
}

/** 仅用于可用性探测。ICMP 不使用端口，独立的 SSL 检查仍有端口。 */
export function formatProbeAddress({ host, port, checkMethod }: { host: string; port: number; checkMethod: string }) {
  if (checkMethod === "icmp") return `${host}（ICMP）`;
  return `${host.includes(":") ? `[${host}]` : host}:${port}`;
}

/** URL 会自动将 127.1、十六进制和带前导零的数字转换为其他地址。 */
export function isAmbiguousIpv4(host: string): boolean {
  if (!/^(?:\d+|0x[\da-f]*)(?:\.(?:\d+|0x[\da-f]*))*\.?$/i.test(host)) return false;
  const parts = host.split(".");
  return parts.length !== 4 || parts.some((part) => !/^(0|[1-9]\d{0,2})$/.test(part) || Number(part) > 255);
}

export function validHostHeader(value: string): boolean {
  if (!value) return true;
  if (/[\s\\/?#@%]/.test(value) || value.endsWith(":")) return false;
  try {
    const url = new URL("https://" + value);
    return url.port !== "0" && !isAmbiguousIpv4(value.replace(/:\d+$/, ""));
  } catch {
    return false;
  }
}

type AddressSuggestion =
  | { host: string; port: number; scheme: null }
  | { host: string; port: number; scheme: "http" | "https"; path: string }
  | { error: string };

/** 仅供表单提示。裸主机和 IPv6 仍交给原有校验，不能把 IPv6 末段当作端口。 */
export function parseTargetAddress(input: string): AddressSuggestion | null {
  const value = input.trim();
  if (!value) return null;
  const invalidPort = { error: "端口请填写 1 到 65535 之间的整数。" };
  const invalidIp = { error: "请用完整的十进制 IPv4 地址，每段不带前导零。" };
  if (!value.includes("://")) {
    if (/[/?#@\\]/.test(value)) return { error: "请只填主机，或粘贴以 http:// 或 https:// 开头的完整网址。" };
    const endpoint = /^(\[[^\]]+\]|[^:\s]+):([^:]*)$/.exec(value);
    if (isAmbiguousIpv4(endpoint?.[1] ?? value)) return invalidIp;
    if (!endpoint) return null;
    const port = Number(endpoint[2]);
    if (!/^\d+$/.test(endpoint[2]) || port < 1 || port > 65535) return invalidPort;
    return { host: endpoint[1], port, scheme: null };
  }

  const authority = /^https?:\/\/([^/?#]+)/i.exec(value)?.[1];
  if (!authority || /[\\\r\n\t]/.test(value)) return { error: "请检查网址格式，仅支持 HTTP 和 HTTPS。" };
  if (authority.includes("@")) return { error: "请移除网址中的账号和密码后再填写。" };
  if (authority.endsWith(":")) return invalidPort;
  try {
    const url = new URL(value);
    const scheme = url.protocol === "https:" ? "https" : "http";
    const port = url.port ? Number(url.port) : scheme === "https" ? 443 : 80;
    if (!port) return invalidPort;
    const host = url.hostname.replace(/^\[|\]$/g, "");
    if (/^[\d.]+$/.test(host) && host !== authority.replace(/:\d+$/, "")) return invalidIp;
    const path = url.pathname + url.search;
    if (path.length > 512) return { error: "请求路径及查询参数不能超过 512 个字符。" };
    return { host, port, scheme, path };
  } catch {
    return { error: "无法识别网址，请检查主机和端口。IPv6 地址需要用方括号包裹。" };
  }
}
