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
  const server = createGatewayServer(config, { idempotencyStore, deliveryHistoryStore });
  server.once("close", () => {
    idempotencyStore.close();
    deliveryHistoryStore.close();
  });
  server.listen(config.port, config.host, () => {
    console.log(`[server-reminder-feishu] listening on http://${config.host}:${config.port}`);
  });

  const shutdown = (signal: string) => {
    console.log(`[server-reminder-feishu] received ${signal}, shutting down`);
    server.close((error) => {
      if (error) {
        console.error("[server-reminder-feishu] shutdown failed", error);
        process.exitCode = 1;
      }
    });
  };
  process.once("SIGTERM", () => shutdown("SIGTERM"));
  process.once("SIGINT", () => shutdown("SIGINT"));
} catch (error) {
  console.error("[server-reminder-feishu] startup failed:", error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
