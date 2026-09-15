import type { Metadata } from "next";
import Link from "next/link";
import { SecurityPanel } from "@/components/SecurityPanel";

export const metadata: Metadata = { title: "安全与权限" };

export default function SecurityPage() {
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold text-zinc-100">安全与权限</h1>
        <p className="mt-1 text-sm text-zinc-500">
          查看访问模式、登录限流和审计记录。令牌轮换步骤见{" "}
          <Link className="text-sky-400 hover:text-sky-300" href="/login">管理登录</Link>。
        </p>
      </div>
      <SecurityPanel />
    </div>
  );
}
