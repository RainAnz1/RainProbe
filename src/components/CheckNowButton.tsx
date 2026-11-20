"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

export function CheckNowButton({ targetId }: { targetId: number }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<string | null>(null);

  async function onClick() {
    setBusy(true);
    setResult(null);
    try {
      const res = await fetch(`/api/targets/${targetId}/check`, { method: "POST" });
      const data = (await res.json()) as { ok?: boolean; latencyMs?: number | null; error?: string; retryCount?: number };
      if (res.status === 401) {
        setResult("需要管理授权（/login）");
        return;
      }
      setResult(
        res.ok && data.ok
          ? data.retryCount
            ? `连接不稳定（重试 ${data.retryCount} 次后连通）`
            : data.latencyMs !== null && data.latencyMs !== undefined
              ? `延迟 ${data.latencyMs} ms`
              : "可达"
          : `失败：${data.error ?? "未知错误"}`,
      );
      router.refresh();
    } catch {
      setResult("请求失败");
    } finally {
      setBusy(false);
    }
  }

  return (
    <span className="flex items-center gap-2">
      {result ? <span className="text-xs text-zinc-500">{result}</span> : null}
      <button type="button" onClick={onClick} disabled={busy} className="btn btn-ghost">
        {busy ? "检测中…" : "立即检测"}
      </button>
    </span>
  );
}
