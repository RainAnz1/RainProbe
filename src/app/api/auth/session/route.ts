import { getAuthState } from "@/lib/auth";
import { loginRateLimitConfig } from "@/lib/security-audit";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  return Response.json({ ...getAuthState(req), loginRateLimit: loginRateLimitConfig() });
}
