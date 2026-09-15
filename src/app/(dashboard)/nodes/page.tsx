import type { Metadata } from "next";
import Link from "next/link";
import { NodeManager } from "@/components/NodeManager";

export const metadata: Metadata = { title: "探测节点" };

export default function NodesPage() {
  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <div>
        <h1 className="text-xl font-semibold text-zinc-100">探测节点</h1>
        <p className="mt-1 text-sm text-zinc-500">
          注册多个分布式探测节点后，系统会按节点对比可达性与延迟；国内节点全部超时且海外节点正常时，
          被墙判定会从「疑似」升级为「确认」。内置节点由本机 worker 自动维护。
        </p>
      </div>
      <section className="card">
        <NodeManager />
      </section>
      <p className="text-xs text-zinc-500">
        注册、轮换和删除需要管理权限；如提示未授权，请先前往{" "}
        <Link className="text-sky-400" href="/login">
          管理登录
        </Link>
        。
      </p>
    </div>
  );
}
