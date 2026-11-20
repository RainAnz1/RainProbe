import type { Metadata } from "next";
import Link from "next/link";
import { TargetForm } from "@/components/TargetForm";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "添加监控" };

export default function NewTargetPage() {
  return (
    <div className="mx-auto max-w-2xl">
      <h1 className="mb-6 text-lg font-semibold">添加监控目标</h1>
      <TargetForm />
      <p className="mt-4 text-xs leading-relaxed text-zinc-500">
        后台每 5 分钟探测目标，并对新添加的证书目标执行首检。证书随后每日复查。
        如需接收飞书通知，可在<Link href="/alerts" className="mx-1 text-sky-400 hover:underline">告警设置</Link>配置机器人。
      </p>
    </div>
  );
}
