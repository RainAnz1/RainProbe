import type { Metadata } from "next";
import Link from "next/link";
import { AlertManager } from "@/components/AlertManager";

export const metadata: Metadata = { title: "告警管理" };

export default function AlertsPage() {
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold text-zinc-100">告警管理</h1>
        <p className="mt-1 text-sm text-zinc-500">
          查看 Telegram、邮件、Webhook 与飞书配置状态，发送测试通知并追踪失败重试。
        </p>
      </div>
      <AlertManager />
      <p className="text-xs text-zinc-500">
        渠道配置仍通过部署环境变量管理；修改后请重建 Web 与 worker。未登录时请先前往{" "}
        <Link className="text-sky-400" href="/login">管理登录</Link>。
      </p>
    </div>
  );
}
