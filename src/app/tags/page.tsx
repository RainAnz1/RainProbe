import type { Metadata } from "next";
import Link from "next/link";
import { TagManager } from "@/components/TagManager";

export const metadata: Metadata = { title: "标签管理" };

export default function TagsPage() {
  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <div>
        <h1 className="text-xl font-semibold text-zinc-100">标签管理</h1>
        <p className="mt-1 text-sm text-zinc-500">
          新建、重命名或删除监控标签。删除标签不会删除关联的监控目标。
        </p>
      </div>
      <section className="card">
        <TagManager />
      </section>
      <p className="text-xs text-zinc-500">
        修改操作需要管理权限；如提示未授权，请先前往{" "}
        <Link className="text-sky-400" href="/login">
          管理登录
        </Link>
        。
      </p>
    </div>
  );
}
