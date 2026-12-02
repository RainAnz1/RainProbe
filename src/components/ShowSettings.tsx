"use client";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";

type Row = { id: number; name: string; alias: string | null };
export function ShowSettings({
  enabled,
  canPublish,
  rows,
}: {
  enabled: boolean;
  canPublish: boolean;
  rows: Row[];
}) {
  const router = useRouter();
  const [refreshing, startTransition] = useTransition();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  async function save(change: { enabled: boolean } | { targetId: number; alias: string }) {
    setBusy(true);
    try {
      const res = await fetch("/api/admin/show", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(change),
      });
      if (!res.ok) throw new Error((await res.json()).error || "保存失败");
      setMessage("设置已保存");
      startTransition(() => router.refresh());
    } catch (err) {
      setMessage(err instanceof Error ? err.message : "保存失败");
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <button
          className="btn btn-ghost"
          disabled={busy || refreshing || (!enabled && !canPublish)}
          onClick={() => save({ enabled: !enabled })}
        >
          {enabled ? "关闭公开页" : "开启公开页"}
        </button>
        {enabled && canPublish && (
          <Link className="text-emerald-400" href="/show">
            查看公开页 ↗
          </Link>
        )}
      </div>
      <p className="text-sm text-zinc-400">
        {canPublish
          ? "填写对外名称并保存即可发布该目标。留空保存可撤下。"
          : "公开页当前不可访问。发布服务需要 AUTH_ENABLED=true 和管理员密码。"}
      </p>
      {canPublish && rows.map((r) => (
        <form
          key={r.id}
          className="flex flex-wrap items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void save({ targetId: r.id, alias: String(new FormData(e.currentTarget).get("alias") ?? "") });
          }}
        >
          <label className="min-w-0 flex-1 text-sm">
            {r.name}
            <input
              name="alias"
              className="input mt-1"
              defaultValue={r.alias ?? ""}
              placeholder="未发布 · 填写对外名称"
              maxLength={64}
            />
          </label>
          <button className="btn btn-ghost" disabled={busy || refreshing}>
            保存
          </button>
        </form>
      ))}
      <p role="status" className="text-sm text-zinc-400">
        {message}
      </p>
    </div>
  );
}
