import type { Metadata } from "next";
import Link from "next/link";
import { FeishuSettingsForm } from "@/components/FeishuSettingsForm";

export const metadata: Metadata = { title: "告警设置" };

export default function AlertsPage() {
  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-zinc-100">告警设置</h1>
          <p className="mt-1 text-sm text-zinc-400">管理群机器人，查看故障、升级与恢复通知的投递结果。</p>
        </div>
        <Link href="/targets/new" className="btn btn-ghost">添加监控目标</Link>
      </div>
      <FeishuSettingsForm />

    </div>
  );
}
