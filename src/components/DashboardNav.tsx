"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

const routes = [
  ["/", "总览"],
  ["/incidents", "事件"],
  ["/alerts", "飞书告警"],
  ["/tags", "标签"],
  ["/system", "系统"],
];

export function DashboardNav() {
  const path = usePathname();
  return (
    <nav
      aria-label="主导航"
      className="order-last flex w-full items-center gap-1 overflow-x-auto sm:order-none sm:w-auto"
    >
      {routes.map(([href, label]) => {
        const current = path === href || (href === "/" && path.startsWith("/targets/"));
        return (
          <Link
            key={href}
            href={href}
            aria-current={current ? "page" : undefined}
            className={`shrink-0 rounded-md px-3 py-2 text-sm ${current ? "bg-zinc-800 font-medium text-zinc-100" : "text-zinc-400 hover:text-zinc-100"}`}
          >
            {label}
          </Link>
        );
      })}
    </nav>
  );
}
