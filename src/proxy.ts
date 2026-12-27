import { NextRequest, NextResponse } from "next/server";
import { authEnabled, getAuthState } from "@/lib/admin-session";
import { loginDestination } from "@/lib/login-destination";

const publicPages = new Set(["/login", "/show", "/status", "/favicon.ico", "/icon.svg"]);

export function proxy(req: NextRequest) {
  const path = req.nextUrl.pathname;
  // API 在 handler 内鉴权，以保留各接口的审计、机器人独立令牌和健康探针契约。
  if (
    path.startsWith("/api/") ||
    publicPages.has(path) ||
    !authEnabled() ||
    getAuthState(req).authenticated
  ) {
    return NextResponse.next();
  }
  const login = req.nextUrl.clone();
  login.pathname = "/login";
  login.search = "";
  login.searchParams.set("next", path === "/incidents" ? loginDestination(path + req.nextUrl.search) : path);
  return NextResponse.redirect(login);
}

export const config = { matcher: ["/((?!_next/static/|_next/image|_next/webpack-hmr).*)"] };
