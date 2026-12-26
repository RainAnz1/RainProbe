import type { Metadata } from "next";
import Link from "next/link";
import { TargetForm } from "@/components/TargetForm";
import { globalEscalationSteps, quietHoursTimeZone } from "@/lib/alert-rules";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "添加监控" };

export default function NewTargetPage() {
  return (
    <div className="mx-auto max-w-2xl">
      <h1 className="mb-6 text-lg font-semibold">添加监控目标</h1>
      <TargetForm quietTimeZone={quietHoursTimeZone()} escalationDefaults={globalEscalationSteps()} />
      <p className="mt-4 text-xs leading-relaxed text-zinc-500">
        后台按系统设置的间隔探测目标。开启 SSL 监控后，后台会执行证书首检。
        如需接收飞书通知，可在<Link href="/alerts" className="mx-1 text-sky-400 hover:underline">告警设置</Link>配置机器人。
      </p>
    </div>
  );
}
