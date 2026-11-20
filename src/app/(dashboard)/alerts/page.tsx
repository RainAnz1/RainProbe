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
          <p className="mt-1 text-sm text-zinc-400">把证书临期、失效及其他已启用的告警发到飞书群。</p>
        </div>
        <Link href="/targets/new" className="btn btn-ghost">添加监控目标</Link>
      </div>
      <FeishuSettingsForm />
      <p className="text-sm leading-relaxed text-zinc-400">
        在监控目标中填写域名或 IP 和 TLS 端口，开启「监控 SSL 证书」和「SSL 证书」告警。
        新目标在下一轮后台扫描时进行首检，之后每天检查一次。
      </p>
    </div>
  );
}
