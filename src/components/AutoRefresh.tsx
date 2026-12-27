"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";

/** 后台标签页暂停轮询。回来时若已错过刷新时间，立即补一次。 */
export function scheduleVisibleRefresh(refresh: () => void, intervalMs: number) {
  let due = Date.now() + intervalMs;
  let timer: number;
  function schedule() {
    window.clearTimeout(timer);
    if (document.hidden) return;
    const now = Date.now();
    if (now >= due) {
      due = now + intervalMs;
      refresh();
    }
    timer = window.setTimeout(schedule, due - now);
  }
  document.addEventListener("visibilitychange", schedule);
  schedule();
  return () => {
    window.clearTimeout(timer);
    document.removeEventListener("visibilitychange", schedule);
  };
}

export function AutoRefresh({ seconds = 60 }: { seconds?: number }) {
  const router = useRouter();
  useEffect(() => scheduleVisibleRefresh(() => router.refresh(), seconds * 1000), [router, seconds]);
  return null;
}
