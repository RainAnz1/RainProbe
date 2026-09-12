"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";

/** 定时触发服务端组件重新渲染，模拟实时刷新 */
export function AutoRefresh({ seconds = 60 }: { seconds?: number }) {
  const router = useRouter();
  useEffect(() => {
    const id = setInterval(() => router.refresh(), seconds * 1000);
    return () => clearInterval(id);
  }, [router, seconds]);
  return null;
}
