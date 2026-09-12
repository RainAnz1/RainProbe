import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  reactStrictMode: true,
  // better-sqlite3 是原生模块，禁止被打包进 bundle
  serverExternalPackages: ["better-sqlite3"],
  // lint 由 CI 独立步骤执行
  eslint: { ignoreDuringBuilds: true },
};

export default nextConfig;
