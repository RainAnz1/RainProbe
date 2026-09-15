import type { Metadata } from "next";
import Link from "next/link";
import { AnnouncementManager } from "@/components/AnnouncementManager";

export const metadata: Metadata = { title: "公告管理" };

export default function AnnouncementsPage() {
  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <div>
        <h1 className="text-xl font-semibold text-zinc-100">公告管理</h1>
        <p className="mt-1 text-sm text-zinc-500">
          发布维护计划或故障说明，生效期内会显示在{" "}
          <Link className="text-sky-400" href="/status">
            公开状态页
          </Link>
          。内容会原样展示给组织外访问者，不要写入主机名、内网地址或凭据。
        </p>
      </div>
      <AnnouncementManager />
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
