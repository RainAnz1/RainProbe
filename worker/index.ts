// M1 占位入口：探测调度在 M2 实现（见 docs/development-plan.md 里程碑）。
// 保持进程存活，使 Docker 编排与 CI 冒烟测试可提前验证。
console.log("[worker] started (idle) — 探测调度将在 M2 实现");

const keepAlive = setInterval(() => {}, 60_000);

function shutdown() {
  clearInterval(keepAlive);
  process.exit(0);
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
