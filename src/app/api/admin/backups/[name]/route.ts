import { readFileSync, statSync } from "node:fs";
import { isAuthorizedMutation } from "@/lib/auth";
import { dbType } from "@/lib/db";
import { resolveBackupPath } from "@/lib/db/backup";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ name: string }> };

export async function GET(req: Request, { params }: Ctx) {
  if (!(await isAuthorizedMutation(req))) {
    return Response.json({ error: "未授权" }, { status: 401 });
  }
  if (dbType === "postgres") {
    return Response.json({ error: "PostgreSQL 模式下不支持此操作" }, { status: 400 });
  }
  try {
    const { name } = await params;
    const filePath = resolveBackupPath(name);
    const stat = statSync(filePath);
    const body = Uint8Array.from(readFileSync(filePath)).buffer;
    return new Response(body, {
      headers: {
        "Cache-Control": "no-store",
        "Content-Disposition": `attachment; filename="${name}"`,
        "Content-Length": String(stat.size),
        "Content-Type": "application/vnd.sqlite3",
      },
    });
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return Response.json(
      { error: code === "ENOENT" ? "备份不存在" : error instanceof Error ? error.message : String(error) },
      { status: code === "ENOENT" ? 404 : 400 },
    );
  }
}
