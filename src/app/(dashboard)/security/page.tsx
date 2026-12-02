import type { Metadata } from "next";
import { SecurityPanel } from "@/components/SecurityPanel";

export const metadata: Metadata = { title: "安全与权限" };

export default function SecurityPage() {
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold text-zinc-100">安全与权限</h1>
        <p className="mt-1 text-sm text-zinc-500">
          查看当前访问模式、登录限流和最近的安全审计记录。
        </p>
      </div>
      <SecurityPanel />
    </div>
  );
}
