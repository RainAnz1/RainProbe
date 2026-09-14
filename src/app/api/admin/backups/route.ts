import { createOnlineBackup, listBackups } from "@/lib/db/backup";
import { sqlite } from "@/lib/db";
import { isAuthorizedMutation } from "@/lib/auth";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  if (!isAuthorizedMutation(req)) {
    return Response.json({ error: "未授权" }, { status: 401 });
  }
  return Response.json({ backups: listBackups() });
}

export async function POST(req: Request) {
  if (!isAuthorizedMutation(req)) {
    return Response.json({ error: "未授权" }, { status: 401 });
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
