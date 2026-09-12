"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

export function DeleteTargetButton({ targetId, name }: { targetId: number; name: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);

  async function onDelete() {
    if (!window.confirm(`确定删除监控目标「${name}」？相关历史数据将一并删除。`)) return;
    setBusy(true);
    try {
      const res = await fetch(`/api/targets/${targetId}`, { method: "DELETE" });
      if (res.ok) {
        router.push("/");
        router.refresh();
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <button type="button" onClick={onDelete} disabled={busy} className="btn btn-danger">
      删除
    </button>
  );
}
