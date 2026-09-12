"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

export function DeleteTargetButton({ targetId, name }: { targetId: number; name: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function onDelete() {
    if (!window.confirm(`确定删除监控目标「${name}」？相关历史数据将一并删除。`)) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/targets/${targetId}`, { method: "DELETE" });
      if (res.ok) {
        router.push("/");
        router.refresh();
      } else {
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        setError(
          res.status === 401
            ? "需要管理授权：请先在 /login 页输入 ADMIN_TOKEN"
            : (data.error ?? "删除失败"),
        );
      }
    } catch {
      setError("网络错误，请重试");
    } finally {
      setBusy(false);
    }
  }

  return (
    <span className="flex items-center gap-2">
      {error ? <span className="text-xs text-red-400">{error}</span> : null}
      <button type="button" onClick={onDelete} disabled={busy} className="btn btn-danger">
        删除
      </button>
    </span>
  );
}
