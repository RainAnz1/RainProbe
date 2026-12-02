import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  reactStrictMode: true,
  async headers() {
    return [{
      source: "/api/:path*",
      headers: [{ key: "Cache-Control", value: "private, no-store" }],
    }];
  },
  // better-sqlite3 是原生模块，禁止被打包进 bundle
  serverExternalPackages: ["better-sqlite3"],
};

export default nextConfig;
