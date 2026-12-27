"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

export function DeleteTargetButton({ targetId, name, settingsRevision }: {
  targetId: number; name: string; settingsRevision: number;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function onDelete() {
    if (!window.confirm(`确定删除监控目标「${name}」？相关历史数据将一并删除。`)) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/targets/${targetId}?settingsRevision=${settingsRevision}`, { method: "DELETE" });
      if (res.ok) {
        router.replace("/");
        router.refresh();
      } else {
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        if (res.status === 409 || res.status === 404) router.refresh();
        setError(
          res.status === 401
            ? "需要管理员权限，请重新登录。"
            : (data.error ?? "删除失败"),
        );
      }
    } catch {
      setError("无法确认删除结果，请先核对目标列表。");
      router.refresh();
    } finally {
      setBusy(false);
    }
  }

  return (
    <span className="flex items-center gap-2">
      {error ? <span role="alert" className="text-xs text-red-400">{error}</span> : null}
      <button type="button" onClick={onDelete} disabled={busy} className="btn btn-danger">
        删除
      </button>
    </span>
  );
}
