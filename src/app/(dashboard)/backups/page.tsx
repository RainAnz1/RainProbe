import type { Metadata } from "next";
import Link from "next/link";
import { BackupManager } from "@/components/BackupManager";

export const metadata: Metadata = { title: "数据库备份" };

export default function BackupsPage() {
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold text-zinc-100">数据库备份</h1>
        <p className="mt-1 text-sm text-zinc-500">
          管理一致性 SQLite 快照。恢复必须按文档停止 Web 与 worker 后通过 CLI 执行。
        </p>
      </div>
      <section className="card">
        <BackupManager />
      </section>
      <p className="text-xs text-zinc-500">
        如页面提示未授权，请先前往 <Link className="text-sky-400" href="/login">管理登录</Link>。
      </p>
    </div>
  );
}
