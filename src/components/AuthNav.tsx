import Link from "next/link";

export function AuthNav({ signedIn }: { signedIn: boolean }) {
  return (
    <div className="flex items-center gap-2">
      {signedIn && <Link href="/login" className="btn btn-ghost">管理员</Link>}
      <Link href="/targets/new" className="btn btn-primary">添加监控</Link>
    </div>
  );
}
