import { adminTokenConfigured, verifyAdminToken } from "@/lib/auth";

export const dynamic = "force-dynamic";

/** 管理令牌登录：校验后写入 HttpOnly Cookie，供网页端 Dashboard 的变更操作使用 */
export async function POST(req: Request) {
  if (!adminTokenConfigured()) {
    return Response.json({ error: "服务端未设置 ADMIN_TOKEN，无需登录" }, { status: 400 });
  }
  const body = (await req.json().catch(() => null)) as { token?: string } | null;
  const token = typeof body?.token === "string" ? body.token.trim() : "";
  if (!verifyAdminToken(token)) {
    return Response.json({ error: "令牌错误" }, { status: 401 });
  }
  const proto = req.headers.get("x-forwarded-proto") ?? "http";
  const secure = proto === "https" ? "; Secure" : "";
  const cookie = `admin_token=${encodeURIComponent(token)}; Path=/; Max-Age=${30 * 86_400}; HttpOnly; SameSite=Lax${secure}`;
  return new Response(JSON.stringify({ ok: true }), {
    status: 200,
    headers: { "Content-Type": "application/json", "Set-Cookie": cookie },
  });
}

/** 清除管理令牌 Cookie */
export async function DELETE() {
  return new Response(JSON.stringify({ ok: true }), {
    status: 200,
    headers: {
      "Content-Type": "application/json",
      "Set-Cookie": "admin_token=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax",
    },
  });
}
