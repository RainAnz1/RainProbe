import { createOnlineBackup, listBackups } from "@/lib/db/backup";
import { sqlite, dbType } from "@/lib/db";
import { isAuthorizedMutation } from "@/lib/auth";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  if (!(await isAuthorizedMutation(req))) {
    return Response.json({ error: "未授权" }, { status: 401 });
  }
  if (dbType === "postgres") {
    return Response.json({ backups: [], note: "PostgreSQL 模式下请使用 pg_dump 进行备份" });
  }
  return Response.json({ backups: listBackups() });
}

export async function POST(req: Request) {
  if (!(await isAuthorizedMutation(req))) {
    return Response.json({ error: "未授权" }, { status: 401 });
  }
  if (dbType === "postgres") {
    return Response.json(
      { error: "PostgreSQL 模式下内置备份不可用，请使用 pg_dump" },
      { status: 501 },
    );
  }
  if (!sqlite) {
    return Response.json({ error: "SQLite 实例不可用" }, { status: 500 });
  }
  try {
    const backup = await createOnlineBackup(sqlite);
    return Response.json({ backup }, { status: 201 });
  } catch (error) {
    return Response.json(
      { error: error instanceof Error ? error.message : String(error) },
      { status: 500 },
    );
  }
}
