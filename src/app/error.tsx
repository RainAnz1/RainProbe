"use client";

export default function GlobalErrorPage({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <div className="card mx-auto mt-10 max-w-md text-center">
      <h1 className="text-lg font-semibold">页面出错了</h1>
      <p className="mt-2 break-all text-sm text-zinc-500">
        {error.message || "发生未知错误，请稍后重试。"}
      </p>
      <button type="button" onClick={reset} className="btn btn-primary mt-4">
        重试
      </button>
    </div>
  );
}
