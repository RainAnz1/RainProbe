"use client";

import { useCallback, useEffect, useState } from "react";

interface Tag {
  id: number;
  name: string;
  targetCount: number;
}

async function responseError(response: Response): Promise<string> {
  const data = (await response.json().catch(() => null)) as { error?: string } | null;
  return response.status === 401
    ? "需要管理授权，请先前往管理登录页面。"
    : (data?.error ?? `请求失败（HTTP ${response.status}）`);
}

async function fetchTags(): Promise<Tag[]> {
  const response = await fetch("/api/tags", { cache: "no-store" });
  if (!response.ok) throw new Error(await responseError(response));
  const data = (await response.json()) as { tags: Tag[] };
  return data.tags;
}

export function TagManager() {
  const [tags, setTags] = useState<Tag[]>([]);
  const [newName, setNewName] = useState("");
  const [editing, setEditing] = useState<number | null>(null);
  const [editName, setEditName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setTags(await fetchTags());
  }, []);

  useEffect(() => {
    let active = true;
    fetchTags().then(
      (items) => {
        if (active) setTags(items);
      },
      (reason) => {
        if (active) setError(reason instanceof Error ? reason.message : String(reason));
      },
    );
    return () => {
      active = false;
    };
  }, []);

  async function createTag(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const response = await fetch("/api/tags", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: newName }),
      });
      if (!response.ok) throw new Error(await responseError(response));
      setNewName("");
      await refresh();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  }

  async function renameTag(id: number) {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch(`/api/tags/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: editName }),
      });
      if (!response.ok) throw new Error(await responseError(response));
      setEditing(null);
      await refresh();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  }

  async function deleteTag(tag: Tag) {
    const message = tag.targetCount
      ? `删除“${tag.name}”后，${tag.targetCount} 个监控目标将变为无标签。确定继续吗？`
      : `确定删除标签“${tag.name}”吗？`;
    if (!window.confirm(message)) return;
    setBusy(true);
    setError(null);
    try {
      const response = await fetch(`/api/tags/${tag.id}`, { method: "DELETE" });
      if (!response.ok) throw new Error(await responseError(response));
      await refresh();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-5">
      <form className="flex gap-2" onSubmit={createTag}>
        <input
          className="input"
          value={newName}
          onChange={(event) => setNewName(event.target.value)}
          placeholder="新标签名称，例如：生产环境"
          maxLength={32}
          required
        />
        <button className="btn btn-primary shrink-0" disabled={busy} type="submit">
          新建标签
        </button>
      </form>
      {error ? <p className="rounded border border-red-900 bg-red-950/40 p-3 text-sm text-red-300">{error}</p> : null}
      <div className="divide-y divide-zinc-800 rounded-lg border border-zinc-800">
        {tags.map((tag) => (
          <div key={tag.id} className="flex flex-wrap items-center gap-3 px-4 py-3">
            {editing === tag.id ? (
              <input
                className="input min-w-48 flex-1"
                value={editName}
                onChange={(event) => setEditName(event.target.value)}
                maxLength={32}
                autoFocus
              />
            ) : (
              <div className="min-w-48 flex-1">
                <div className="text-sm text-zinc-200">{tag.name}</div>
                <div className="mt-0.5 text-xs text-zinc-500">关联 {tag.targetCount} 个监控目标</div>
              </div>
            )}
            {editing === tag.id ? (
              <>
                <button className="btn" disabled={busy} onClick={() => renameTag(tag.id)}>
                  保存
                </button>
                <button className="btn" disabled={busy} onClick={() => setEditing(null)}>
                  取消
                </button>
              </>
            ) : (
              <>
                <button
                  className="btn"
                  disabled={busy}
                  onClick={() => {
                    setEditing(tag.id);
                    setEditName(tag.name);
                  }}
                >
                  重命名
                </button>
                <button className="btn text-red-300" disabled={busy} onClick={() => deleteTag(tag)}>
                  删除
                </button>
              </>
            )}
          </div>
        ))}
        {tags.length === 0 ? (
          <div className="px-4 py-10 text-center text-sm text-zinc-500">暂无标签，请先新建一个。</div>
        ) : null}
      </div>
    </div>
  );
}
