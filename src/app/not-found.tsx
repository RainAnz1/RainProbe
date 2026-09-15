import Link from "next/link";

export default function NotFound() {
  return (
    <main className="mx-auto max-w-6xl px-4 py-6">
      <div className="card mx-auto mt-10 max-w-md text-center">
        <h1 className="text-lg font-semibold">404 · 页面不存在</h1>
        <p className="mt-2 text-sm text-zinc-500">你访问的监控目标或页面不存在，可能已被删除。</p>
        <Link href="/" className="btn btn-primary mt-4">
          返回总览
        </Link>
      </div>
    </main>
  );
}
