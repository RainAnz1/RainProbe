import { isAuthorizedMutation } from "@/lib/auth";
import { resolveBackupPath, verifyDatabaseFile } from "@/lib/db/backup";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ name: string }> };

export async function POST(req: Request, { params }: Ctx) {
  if (!isAuthorizedMutation(req)) {
    return Response.json({ error: "未授权" }, { status: 401 });
  }
  try {
    const { name } = await params;
    const verification = verifyDatabaseFile(resolveBackupPath(name));
    return Response.json({ verification }, { status: verification.ok ? 200 : 422 });
  } catch (error) {
    return Response.json(
      { error: error instanceof Error ? error.message : String(error) },
      { status: 400 },
    );
  }
}
