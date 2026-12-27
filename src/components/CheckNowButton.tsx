"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { httpStatusFamily, httpStatusFromError } from "@/lib/probes/probe-error";

export function CheckNowButton({ targetId, settingsRevision }: { targetId: number; settingsRevision: number }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ text: string; revision?: number } | null>(null);
  const [unauthorized, setUnauthorized] = useState(false);

  useEffect(() => {
    if (!result) return;
    const timeout = setTimeout(() => setResult(null), 10_000);
    return () => clearTimeout(timeout);
  }, [result]);

  async function onClick() {
    setBusy(true);
    setResult(null);
    setUnauthorized(false);
    try {
      const res = await fetch(`/api/targets/${targetId}/check?settingsRevision=${settingsRevision}`, { method: "POST" });
      if (res.status === 401) {
        setUnauthorized(true);
        return;
      }
      const data = (await res.json()) as {
        ok?: boolean; latencyMs?: number | null; error?: string | null; errorKind?: string | null; retryCount?: number;
      };
      if (!res.ok) {
        setResult({ text: data.error ?? "请求失败，请稍后重试" });
        if (res.status === 409 || res.status === 404) router.refresh();
        return;
      }
      const status = data.ok === false && data.errorKind === "http_status" ? httpStatusFromError(data.error) : null;
      setResult({
        revision: settingsRevision,
        text: data.ok
          ? data.retryCount
            ? `连接不稳定（重试 ${data.retryCount} 次后连通）`
            : data.latencyMs !== null && data.latencyMs !== undefined
              ? `延迟 ${data.latencyMs} ms`
              : "可达"
          : `失败${status === null ? "" : ` · ${httpStatusFamily(status)}`}：${data.error ?? "未知错误"}`,
      });
      router.refresh();
    } catch {
      setResult({ text: "请求失败" });
    } finally {
      setBusy(false);
    }
  }

  return (
    <span className="flex min-w-0 flex-wrap items-center gap-2">
      {unauthorized && <Link href={`/login?next=/targets/${targetId}`} className="text-sm text-sky-400">请重新登录</Link>}
      {result && (result.revision === undefined || result.revision === settingsRevision) && (
        <span role="status" className="min-w-0 break-words text-xs text-zinc-400">本次探测 · {result.text}</span>
      )}
      <button type="button" onClick={onClick} disabled={busy} className="btn btn-ghost">
        {busy ? "探测中…" : "立即探测连通性"}
      </button>
    </span>
  );
}
