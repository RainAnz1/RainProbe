import type { Metadata } from "next";
import { TargetForm } from "@/components/TargetForm";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "添加监控" };

export default function NewTargetPage() {
  return (
    <div className="mx-auto max-w-2xl">
      <h1 className="mb-6 text-lg font-semibold">添加监控目标</h1>
      <TargetForm />
      <p className="mt-4 text-xs leading-relaxed text-zinc-500">
        添加后探测任务立即执行一次首轮探测；延迟数据每 5 分钟更新，SSL 证书每日检查一次。
        被墙检测与三网延迟为实验功能，依赖平台所在网络位置与第三方接口。
      </p>
    </div>
  );
}
