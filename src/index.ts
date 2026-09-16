import { loadConfig } from "./config.js";
import { SqliteDeliveryHistoryStore } from "./history.js";
import { SqliteIdempotencyStore } from "./idempotency.js";
import { createGatewayServer } from "./server.js";

try {
  const config = loadConfig();
  const idempotencyStore = new SqliteIdempotencyStore(
    config.dataDir,
    config.idempotencyTtlSeconds,
    config.idempotencyMaxEntries,
  );
  const deliveryHistoryStore = new SqliteDeliveryHistoryStore(
    config.dataDir,
    config.historyRetentionSeconds,
    config.historyMaxEntries,
  );
  let ready = true;
  let shutdownStarted = false;
  const server = createGatewayServer(config, {
    idempotencyStore,
    deliveryHistoryStore,
    isReady: () => ready,
  });
  server.once("close", () => {
    idempotencyStore.close();
    deliveryHistoryStore.close();
  });
  server.listen(config.port, config.host, () => {
    console.log(`[server-reminder-feishu] listening on http://${config.host}:${config.port}`);
  });

  const shutdown = (signal: string) => {
    if (shutdownStarted) return;
    shutdownStarted = true;
    ready = false;
    console.log(`[server-reminder-feishu] received ${signal}, draining connections`);

    const forceTimer = setTimeout(() => {
      console.error(`[server-reminder-feishu] shutdown exceeded ${config.shutdownGraceMs}ms, closing connections`);
      process.exitCode = 1;
      server.closeAllConnections();
    }, config.shutdownGraceMs);

    const drainTimer = setTimeout(() => {
      server.close((error) => {
        clearTimeout(forceTimer);
        if (error) {
          console.error("[server-reminder-feishu] shutdown failed", error);
          process.exitCode = 1;
        }
      });
      server.closeIdleConnections();
    }, config.shutdownDrainMs);

    server.once("close", () => {
      clearTimeout(drainTimer);
      clearTimeout(forceTimer);
    });
  };
  process.once("SIGTERM", () => shutdown("SIGTERM"));
  process.once("SIGINT", () => shutdown("SIGINT"));
} catch (error) {
  console.error("[server-reminder-feishu] startup failed:", error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
