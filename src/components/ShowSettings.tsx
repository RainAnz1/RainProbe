"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState, useTransition } from "react";
import type { readShowSettings, ShowGroup, ShowTargetDisplay } from "@/lib/show-settings";

type Settings = Awaited<ReturnType<typeof readShowSettings>>;
type Row = {
  id: number;
  name: string;
  host: string;
  monitored: boolean;
  alias: string | null;
  published: boolean | null;
  showAddress: boolean | null;
  groupId: string | null;
};
type TargetChange = ShowTargetDisplay & {
  targetId: number;
  expectedHost: string;
  expectedDisplay: ShowTargetDisplay | null;
};
type Change = Partial<Omit<Settings, "groups">> | { groups: ShowGroup[]; expectedGroups: ShowGroup[] } | TargetChange;

function GroupEditor({ groups, busy, save }: {
  groups: ShowGroup[];
  busy: boolean;
  save: (groups: ShowGroup[]) => void;
}) {
  const [draft, setDraft] = useState(groups);
  function move(index: number, offset: number) {
    const next = [...draft];
    [next[index], next[index + offset]] = [next[index + offset], next[index]];
    setDraft(next);
  }
  return (
    <form onSubmit={(event) => { event.preventDefault(); save(draft); }} className="space-y-2">
      <h3 className="text-sm font-semibold text-zinc-100">分组标签</h3>
      <p className="text-xs text-zinc-400">按下方顺序展示。删除分组后，所属节点会移到未分组。</p>
      {draft.map((group, index) => (
        <div key={group.id} className="flex flex-wrap items-center gap-1.5">
          <input aria-label={`第 ${index + 1} 个分组名称`} className="input min-w-32 flex-1"
            value={group.name} maxLength={64} required disabled={busy}
            onChange={(event) => setDraft(draft.map((item) => item.id === group.id ? { ...item, name: event.target.value } : item))} />
          <button type="button" className="btn btn-ghost" disabled={busy || index === 0} onClick={() => move(index, -1)}
            aria-label={`上移分组 ${group.name}`}>
            <svg width="16" height="16" viewBox="0 0 24 24" className="fill-none stroke-current" strokeWidth="2" aria-hidden="true">
              <path d="m6 15 6-6 6 6" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
          <button type="button" className="btn btn-ghost" disabled={busy || index === draft.length - 1} onClick={() => move(index, 1)}
            aria-label={`下移分组 ${group.name}`}>
            <svg width="16" height="16" viewBox="0 0 24 24" className="fill-none stroke-current" strokeWidth="2" aria-hidden="true">
              <path d="m6 9 6 6 6-6" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
          <button type="button" className="btn btn-ghost" disabled={busy}
            onClick={() => setDraft(draft.filter((item) => item.id !== group.id))} aria-label={`删除分组 ${group.name}`}>删除</button>
        </div>
      ))}
      <div className="flex flex-wrap gap-2">
        <button type="button" className="btn btn-ghost" disabled={busy || draft.length >= 64}
          onClick={() => setDraft([...draft, { id: crypto.getRandomValues(new Uint32Array(4)).join("-"), name: "" }])}>新增分组</button>
        <button className="btn btn-primary" disabled={busy || JSON.stringify(draft) === JSON.stringify(groups)}>保存分组</button>
      </div>
    </form>
  );
}

function TargetSettings({ row, groups, busy, save }: {
  row: Row;
  groups: ShowGroup[];
  busy: boolean;
  save: (change: TargetChange) => void;
}) {
  return (
    <form className="space-y-2 rounded-md border border-zinc-800 p-3" onSubmit={(event) => {
      event.preventDefault();
      const data = new FormData(event.currentTarget);
      const { alias, published, showAddress, groupId } = row;
      save({
        targetId: row.id,
        alias: String(data.get("alias") ?? ""),
        groupId: String(data.get("groupId") ?? "") || null,
        published: data.has("published"),
        showAddress: data.has("showAddress"),
        expectedHost: row.host,
        expectedDisplay: alias === null || published === null || showAddress === null
          ? null : { alias, published, showAddress, groupId },
      });
    }}>
      <div>
        <p className="break-words text-sm font-medium text-zinc-100">{row.name}{row.monitored ? "" : "（监控已停用）"}</p>
        <p className="break-all font-mono text-xs text-zinc-400">{row.host}</p>
      </div>
      <div className="grid gap-2 sm:grid-cols-2">
        <label className="text-sm">对外名称
          <input name="alias" className="input mt-1" defaultValue={row.alias ?? ""} maxLength={64} disabled={busy} />
        </label>
        <label className="text-sm">公开分组
          <select name="groupId" className="input mt-1" disabled={busy}
            defaultValue={groups.some((group) => group.id === row.groupId) ? row.groupId ?? "" : ""}>
            <option value="">未分组</option>
            {groups.map((group) => <option key={group.id} value={group.id}>{group.name}</option>)}
          </select>
        </label>
      </div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
        <label className="flex items-center gap-2">
          <input type="checkbox" name="published" defaultChecked={row.published ?? false} disabled={busy} /> 对外公开
        </label>
        <label className="flex items-center gap-2">
          <input type="checkbox" name="showAddress" defaultChecked={row.showAddress ?? false} disabled={busy} /> 显示域名 / IP
        </label>
        <button className="btn btn-ghost ml-auto" disabled={busy} aria-label={`保存节点 ${row.name}`}>保存</button>
      </div>
    </form>
  );
}

export function ShowSettings({ settings, canPublish, rows }: { settings: Settings; canPublish: boolean; rows: Row[] }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const router = useRouter();
  const [refreshing, startTransition] = useTransition();
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<{ text: string; error?: boolean } | null>(null);
  const busy = saving || refreshing;
  async function save(change: Change) {
    setSaving(true);
    setFeedback(null);
    try {
      const res = await fetch("/api/admin/show", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(change),
      });
      if (!res.ok) {
        const issue = await res.json().catch(() => null);
        if (res.status === 409 || res.status === 404) startTransition(() => router.refresh());
        throw new Error(issue?.error ?? "保存失败");
      }
      setFeedback({ text: "设置已保存" });
      startTransition(() => router.refresh());
    } catch (error) {
      setFeedback({ text: error instanceof Error ? error.message : "保存失败", error: true });
    } finally {
      setSaving(false);
    }
  }

  const message = feedback && (
    <p role={feedback.error ? "alert" : "status"} className={feedback.error ? "text-sm text-red-400" : "text-sm text-emerald-400"}>
      {feedback.text}
    </p>
  );

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <button className="btn btn-ghost" disabled={busy || (!settings.enabled && !canPublish)}
          onClick={() => void save({ enabled: !settings.enabled })}>
          {settings.enabled ? "关闭公开页" : "开启公开页"}
        </button>
        {canPublish && (
          <button className="btn btn-ghost" type="button" onClick={() => { setFeedback(null); dialog.current?.showModal(); }}>
            自定义分组与节点
          </button>
        )}
        {settings.enabled && canPublish && <Link className="text-sm text-emerald-400 hover:underline" href="/status">查看公开页</Link>}
      </div>
      {canPublish ? (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={settings.showLatency} disabled={busy}
              onChange={(event) => void save({ showLatency: event.target.checked })} /> 显示延迟
          </label>
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={settings.showAddresses} disabled={busy}
              onChange={(event) => void save({ showAddresses: event.target.checked })} /> 允许显示域名 / IP
          </label>
        </div>
      ) : (
        <p className="text-sm text-zinc-400">发布服务需要 AUTH_ENABLED=true 和管理员密码。</p>
      )}
      {message}

      {canPublish && (
        <dialog ref={dialog} aria-labelledby="show-settings-heading" onChange={() => setFeedback(null)}
          className="max-h-[85dvh] w-[calc(100%-2rem)] max-w-2xl overflow-y-auto rounded-xl border border-zinc-800 bg-zinc-900 p-4 text-zinc-100 shadow-xl backdrop:bg-zinc-950/70 sm:p-6">
          <div className="mb-5 flex items-center justify-between gap-4">
            <h2 id="show-settings-heading" className="font-semibold">自定义分组与节点</h2>
            <form method="dialog"><button className="btn btn-ghost">关闭</button></form>
          </div>
          <GroupEditor key={JSON.stringify(settings.groups)} groups={settings.groups} busy={busy}
            save={(groups) => void save({ groups, expectedGroups: settings.groups })} />
          <section className="mt-5 space-y-2 border-t border-zinc-800 pt-4">
            <h3 className="text-sm font-semibold">节点展示</h3>
            <p className="text-xs text-zinc-400">发布节点需要填写对外名称。域名 / IP 仅在此处和全局开关都开启时显示。</p>
            {rows.length === 0 && <p className="text-sm text-zinc-400">暂无监控目标。</p>}
            {rows.map((row) => (
              <TargetSettings key={JSON.stringify(row)} row={row}
                groups={settings.groups} busy={busy} save={(change) => void save(change)} />
            ))}
          </section>
          {message && <div className="sticky bottom-0 mt-4 border-t border-zinc-800 bg-zinc-900 py-2">{message}</div>}
        </dialog>
      )}
    </div>
  );
}
