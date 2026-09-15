"use client";

import { useCallback, useEffect, useState } from "react";
import {
  ANNOUNCEMENT_SEVERITIES,
  ANNOUNCEMENT_SEVERITY_LABEL,
  type AnnouncementSeverity,
} from "@/lib/announcement-severity";
import { formatDateTime } from "@/lib/format";

interface AnnouncementRow {
  id: number;
  title: string;
  body: string;
  severity: AnnouncementSeverity;
  startsAt: number;
  endsAt: number | null;
  published: boolean;
}

async function responseError(response: Response): Promise<string> {
  const data = (await response.json().catch(() => null)) as { error?: string } | null;
  return response.status === 401
    ? "需要管理授权，请先前往管理登录页面。"
    : (data?.error ?? `请求失败（HTTP ${response.status}）`);
}

async function fetchAnnouncements(): Promise<AnnouncementRow[]> {
  const response = await fetch("/api/admin/announcements", { cache: "no-store" });
  if (!response.ok) throw new Error(await responseError(response));
  const data = (await response.json()) as { announcements: AnnouncementRow[] };
  return data.announcements;
}

function toLocalInput(value: number | null): string {
  if (!value) return "";
  const date = new Date(value * 1000);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

function toTimestamp(value: string): number | null {
  return value ? Math.floor(new Date(value).getTime() / 1000) : null;
}

const EMPTY = {
  title: "",
  body: "",
  severity: "maintenance" as AnnouncementSeverity,
  startsAt: "",
  endsAt: "",
  published: true,
};

export function AnnouncementManager() {
  const [rows, setRows] = useState<AnnouncementRow[]>([]);
  const [form, setForm] = useState(EMPTY);
  const [editing, setEditing] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setRows(await fetchAnnouncements());
  }, []);

  useEffect(() => {
    let active = true;
    fetchAnnouncements().then(
      (items) => {
        if (active) setRows(items);
      },
      (reason) => {
        if (active) setError(reason instanceof Error ? reason.message : String(reason));
      },
    );
    return () => {
      active = false;
    };
  }, []);

  function resetForm() {
    setEditing(null);
    setForm(EMPTY);
  }

  async function save(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const response = await fetch(
        editing ? `/api/admin/announcements/${editing}` : "/api/admin/announcements",
        {
          method: editing ? "PATCH" : "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            title: form.title,
            body: form.body,
            severity: form.severity,
            startsAt: toTimestamp(form.startsAt) ?? Math.floor(Date.now() / 1000),
            endsAt: toTimestamp(form.endsAt),
            published: form.published,
          }),
        },
      );
      if (!response.ok) throw new Error(await responseError(response));
      resetForm();
      await refresh();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  }

  async function remove(row: AnnouncementRow) {
    if (!window.confirm(`确定删除公告“${row.title}”吗？`)) return;
    setBusy(true);
    setError(null);
    try {
      const response = await fetch(`/api/admin/announcements/${row.id}`, { method: "DELETE" });
      if (!response.ok) throw new Error(await responseError(response));
      if (editing === row.id) resetForm();
      await refresh();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  }

  function startEdit(row: AnnouncementRow) {
    setEditing(row.id);
    setForm({
      title: row.title,
      body: row.body,
      severity: row.severity,
      startsAt: toLocalInput(row.startsAt),
      endsAt: toLocalInput(row.endsAt),
      published: row.published,
    });
  }

  return (
    <div className="space-y-5">
      <form className="card space-y-4" onSubmit={save}>
        <div className="grid gap-4 sm:grid-cols-3">
          <div className="sm:col-span-2">
            <label className="label" htmlFor="an-title">
              标题
            </label>
            <input
              id="an-title"
              className="input"
              value={form.title}
              onChange={(event) => setForm({ ...form, title: event.target.value })}
              placeholder="例如：香港节点计划内维护"
              maxLength={80}
              required
            />
          </div>
          <div>
            <label className="label" htmlFor="an-severity">
              类型
            </label>
            <select
              id="an-severity"
              className="input"
              value={form.severity}
              onChange={(event) =>
                setForm({ ...form, severity: event.target.value as AnnouncementSeverity })
              }
            >
              {ANNOUNCEMENT_SEVERITIES.map((severity) => (
                <option key={severity} value={severity}>
                  {ANNOUNCEMENT_SEVERITY_LABEL[severity]}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div>
          <label className="label" htmlFor="an-body">
            正文（可选）
          </label>
          <textarea
            id="an-body"
            className="input min-h-24"
            value={form.body}
            onChange={(event) => setForm({ ...form, body: event.target.value })}
            maxLength={2000}
            placeholder="维护影响范围、预计恢复时间等。内容会原样公开展示，不要写主机名、内网地址或凭据。"
          />
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label className="label" htmlFor="an-starts">
              生效时间
            </label>
            <input
              id="an-starts"
              className="input font-mono"
              type="datetime-local"
              value={form.startsAt}
              onChange={(event) => setForm({ ...form, startsAt: event.target.value })}
            />
            <p className="mt-1 text-xs text-zinc-600">留空表示立即生效。</p>
          </div>
          <div>
            <label className="label" htmlFor="an-ends">
              结束时间（可选）
            </label>
            <input
              id="an-ends"
              className="input font-mono"
              type="datetime-local"
              value={form.endsAt}
              onChange={(event) => setForm({ ...form, endsAt: event.target.value })}
            />
            <p className="mt-1 text-xs text-zinc-600">到期后自动从状态页下线；留空表示长期展示。</p>
          </div>
        </div>

        <label className="flex items-center gap-2.5 text-sm text-zinc-300">
          <input
            type="checkbox"
            checked={form.published}
            onChange={(event) => setForm({ ...form, published: event.target.checked })}
            className="size-4 accent-emerald-500"
          />
          已发布（取消勾选保存为草稿，状态页不展示）
        </label>

        <div className="flex gap-2">
          <button className="btn btn-primary" disabled={busy} type="submit">
            {editing ? "保存修改" : "新建公告"}
          </button>
          {editing ? (
            <button className="btn btn-ghost" disabled={busy} type="button" onClick={resetForm}>
              取消编辑
            </button>
          ) : null}
        </div>
      </form>

      {error ? (
        <p className="rounded border border-red-900 bg-red-950/40 p-3 text-sm text-red-300">{error}</p>
      ) : null}

      <div className="divide-y divide-zinc-800 rounded-lg border border-zinc-800">
        {rows.map((row) => (
          <div key={row.id} className="flex flex-wrap items-start gap-3 px-4 py-3">
            <div className="min-w-64 flex-1">
              <div className="flex flex-wrap items-center gap-2 text-sm text-zinc-200">
                <span className="rounded border border-zinc-700 px-1.5 py-0.5 text-xs text-zinc-400">
                  {ANNOUNCEMENT_SEVERITY_LABEL[row.severity]}
                </span>
                {row.title}
                {row.published ? null : <span className="text-xs text-zinc-500">草稿</span>}
              </div>
              <div className="mt-1 text-xs text-zinc-500">
                {formatDateTime(row.startsAt)}
                {row.endsAt ? ` — ${formatDateTime(row.endsAt)}` : " 起，长期展示"}
              </div>
            </div>
            <button className="btn btn-ghost" disabled={busy} onClick={() => startEdit(row)}>
              编辑
            </button>
            <button className="btn text-red-300" disabled={busy} onClick={() => remove(row)}>
              删除
            </button>
          </div>
        ))}
        {rows.length === 0 ? (
          <div className="px-4 py-10 text-center text-sm text-zinc-500">
            暂无公告。维护前发一条，公开状态页会自动展示。
          </div>
        ) : null}
      </div>
    </div>
  );
}
