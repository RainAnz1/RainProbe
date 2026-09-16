import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { RequestError } from "./signature.js";

export const DELIVERY_STATUSES = ["delivered", "duplicate", "failed", "rate_limited"] as const;
export type DeliveryStatus = (typeof DELIVERY_STATUSES)[number];
export type DeliveryAdapter = "server-ssl" | "generic" | "alertmanager" | "grafana" | "sentry" | "test";

export interface DeliveryHistoryRecord {
  requestId: string;
  source: string;
  adapter: DeliveryAdapter;
  status: DeliveryStatus;
  eventHash: string;
  occurredAt: number;
}

export interface DeliveryHistoryItem extends DeliveryHistoryRecord {
  sequence: number;
}

export interface DeliveryHistoryQuery {
  limit: number;
  before?: number;
  source?: string;
  status?: DeliveryStatus;
}

export interface DeliveryHistoryPage {
  items: DeliveryHistoryItem[];
  nextCursor?: number;
}

export interface DeliveryHistoryStore {
  record(record: DeliveryHistoryRecord): void;
  list(query: DeliveryHistoryQuery): DeliveryHistoryPage;
  close?(): void;
}

const SAFE_SOURCE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

export function parseDeliveryHistoryQuery(url: URL): DeliveryHistoryQuery {
  const allowed = new Set(["limit", "before", "source", "status"]);
  for (const key of url.searchParams.keys()) {
    if (!allowed.has(key)) throw new RequestError(400, `不支持的查询参数 ${key}`);
  }

  const limitRaw = url.searchParams.get("limit");
  const limit = limitRaw === null ? 50 : Number(limitRaw);
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
    throw new RequestError(400, "limit 必须是 1-100 的整数");
  }

  const beforeRaw = url.searchParams.get("before");
  const before = beforeRaw === null ? undefined : Number(beforeRaw);
  if (before !== undefined && (!Number.isSafeInteger(before) || before < 1)) {
    throw new RequestError(400, "before 必须是正整数游标");
  }

  const source = url.searchParams.get("source") ?? undefined;
  if (source !== undefined && !SAFE_SOURCE.test(source)) {
    throw new RequestError(400, "source 查询参数无效");
  }

  const statusRaw = url.searchParams.get("status") ?? undefined;
  if (statusRaw !== undefined && !DELIVERY_STATUSES.includes(statusRaw as DeliveryStatus)) {
    throw new RequestError(400, "status 必须是 delivered、duplicate、failed 或 rate_limited");
  }

  return {
    limit,
    ...(before !== undefined ? { before } : {}),
    ...(source !== undefined ? { source } : {}),
    ...(statusRaw !== undefined ? { status: statusRaw as DeliveryStatus } : {}),
  };
}

export class MemoryDeliveryHistoryStore implements DeliveryHistoryStore {
  private readonly records: DeliveryHistoryItem[] = [];
  private nextSequence = 1;

  constructor(
    private readonly retentionSeconds = 30 * 86_400,
    private readonly maxEntries = 10_000,
  ) {}

  record(record: DeliveryHistoryRecord): void {
    this.records.push({ ...record, sequence: this.nextSequence++ });
    const cutoff = record.occurredAt - this.retentionSeconds;
    while (this.records[0] && this.records[0].occurredAt < cutoff) this.records.shift();
    while (this.records.length > this.maxEntries) this.records.shift();
  }

  list(query: DeliveryHistoryQuery): DeliveryHistoryPage {
    const matching = this.records
      .filter((item) => query.before === undefined || item.sequence < query.before)
      .filter((item) => query.source === undefined || item.source === query.source)
      .filter((item) => query.status === undefined || item.status === query.status)
      .sort((left, right) => right.sequence - left.sequence);
    const items = matching.slice(0, query.limit);
    return {
      items,
      ...(matching.length > items.length && items.length > 0
        ? { nextCursor: items[items.length - 1]!.sequence }
        : {}),
    };
  }
}

export class SqliteDeliveryHistoryStore implements DeliveryHistoryStore {
  private readonly database: DatabaseSync;

  constructor(
    dataDir: string,
    private readonly retentionSeconds: number,
    private readonly maxEntries: number,
  ) {
    const absoluteDataDir = resolve(dataDir);
    mkdirSync(absoluteDataDir, { recursive: true, mode: 0o700 });
    this.database = new DatabaseSync(resolve(absoluteDataDir, "reminder.db"));
    this.database.exec("PRAGMA journal_mode = WAL");
    this.database.exec("PRAGMA synchronous = NORMAL");
    this.database.exec("PRAGMA busy_timeout = 5000");
    this.database.exec(`
      CREATE TABLE IF NOT EXISTS delivery_history (
        sequence INTEGER PRIMARY KEY AUTOINCREMENT,
        request_id TEXT NOT NULL,
        source TEXT NOT NULL,
        adapter TEXT NOT NULL,
        status TEXT NOT NULL,
        event_hash TEXT NOT NULL,
        occurred_at INTEGER NOT NULL
      ) STRICT;
      CREATE INDEX IF NOT EXISTS idx_delivery_history_occurred_at
        ON delivery_history (occurred_at);
      CREATE INDEX IF NOT EXISTS idx_delivery_history_source_status_sequence
        ON delivery_history (source, status, sequence DESC);
    `);
  }

  record(record: DeliveryHistoryRecord): void {
    this.database.prepare(`
      INSERT INTO delivery_history (request_id, source, adapter, status, event_hash, occurred_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(
      record.requestId,
      record.source,
      record.adapter,
      record.status,
      record.eventHash,
      record.occurredAt,
    );
    this.database.prepare("DELETE FROM delivery_history WHERE occurred_at < ?")
      .run(record.occurredAt - this.retentionSeconds);
    this.database.prepare(`
      DELETE FROM delivery_history
      WHERE sequence IN (
        SELECT sequence FROM delivery_history
        ORDER BY sequence DESC
        LIMIT -1 OFFSET ?
      )
    `).run(this.maxEntries);
  }

  list(query: DeliveryHistoryQuery): DeliveryHistoryPage {
    const conditions: string[] = [];
    const parameters: Array<string | number> = [];
    if (query.before !== undefined) {
      conditions.push("sequence < ?");
      parameters.push(query.before);
    }
    if (query.source !== undefined) {
      conditions.push("source = ?");
      parameters.push(query.source);
    }
    if (query.status !== undefined) {
      conditions.push("status = ?");
      parameters.push(query.status);
    }
    const where = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
    const rows = this.database.prepare(`
      SELECT sequence, request_id, source, adapter, status, event_hash, occurred_at
      FROM delivery_history
      ${where}
      ORDER BY sequence DESC
      LIMIT ?
    `).all(...parameters, query.limit + 1) as Array<{
      sequence: number;
      request_id: string;
      source: string;
      adapter: DeliveryAdapter;
      status: DeliveryStatus;
      event_hash: string;
      occurred_at: number;
    }>;
    const hasMore = rows.length > query.limit;
    const items = rows.slice(0, query.limit).map((row) => ({
      sequence: row.sequence,
      requestId: row.request_id,
      source: row.source,
      adapter: row.adapter,
      status: row.status,
      eventHash: row.event_hash,
      occurredAt: row.occurred_at,
    }));
    return {
      items,
      ...(hasMore && items.length > 0 ? { nextCursor: items[items.length - 1]!.sequence } : {}),
    };
  }

  close(): void {
    this.database.close();
  }
}
