import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { LibraryPaths } from "@loom/core/paths";
import { DatabaseSync } from "node:sqlite";
import type { LoomTraceMetric, LoomTraceSpan } from "./trace-types.ts";
import { mergeMetric, metricSeries } from "./trace-metrics.ts";

export const TRACE_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
export type LoomTraceStatus = "running" | "completed" | "error" | "aborted" | "interrupted";
export interface LoomTraceRecord {
	id: string;
	threadId: string;
	at: number;
	revision: number;
	status: LoomTraceStatus;
	spans: LoomTraceSpan[];
	blobs?: Record<string, string>;
	settlement?: "done" | "unanswered";
	settlementReason?: string;
}

export interface LoomTraceConversation {
	id: string;
	at: number;
	count: number;
	status: LoomTraceStatus;
	title?: string;
}

export interface TraceDirty {
	spans?: ReadonlySet<string>;
	blobs?: ReadonlySet<string>;
}

/** Missing historical conversation identities must never be merged into one fake conversation. */
export function traceConversationId(record: Pick<LoomTraceRecord, "id" | "threadId">): string {
	return record.threadId || `trace:${record.id}`;
}
const CONVERSATION_KEY = "COALESCE(NULLIF(thread_id, ''), 'trace:' || id)";

type TraceMetaRow = {
	id: string;
	thread_id: string;
	at: number;
	revision: number;
	status: LoomTraceStatus;
	settlement: "done" | "unanswered" | null;
	settlement_reason: string | null;
};

/** Normalized span and blob snapshots plus metrics. Legacy traces.sqlite is never opened or migrated. */
export class TraceStore {
	readonly path: string;
	private readonly db: DatabaseSync;
	private constructor(path: string, db: DatabaseSync) { this.path = path; this.db = db; }
	static async open(root: string): Promise<TraceStore> {
		const dir = new LibraryPaths(root).traces;
		await mkdir(dir, { recursive: true, mode: 0o700 });
		const path = join(dir, "telemetry.sqlite");
		const db = new DatabaseSync(path);
		try {
			db.exec("PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL;");
			// Replace the monolithic v1 traces(body) table cleanly so existing libraries adopt incremental storage.
			const columns = db.prepare("PRAGMA table_info(traces)").all() as { name: string }[];
			if (columns.some((column) => column.name === "body")) {
				db.exec("DROP TABLE IF EXISTS traces; DROP TABLE IF EXISTS trace_spans; DROP TABLE IF EXISTS trace_blobs; VACUUM;");
			}
			db.exec(`CREATE TABLE IF NOT EXISTS traces (
					id TEXT PRIMARY KEY,
					thread_id TEXT NOT NULL DEFAULT '',
					at INTEGER NOT NULL,
					updated_at INTEGER NOT NULL,
					revision INTEGER NOT NULL,
					status TEXT NOT NULL,
					submission_id INTEGER,
					settlement TEXT,
					settlement_reason TEXT
				);
				CREATE INDEX IF NOT EXISTS traces_at ON traces(at DESC, id DESC);
				CREATE INDEX IF NOT EXISTS traces_updated ON traces(updated_at);
				CREATE INDEX IF NOT EXISTS traces_submission ON traces(submission_id);
				CREATE INDEX IF NOT EXISTS traces_conversation ON traces(${CONVERSATION_KEY}, at DESC, id DESC, updated_at, status);
				CREATE TABLE IF NOT EXISTS trace_spans (
					trace_id TEXT NOT NULL,
					id TEXT NOT NULL,
					seq INTEGER NOT NULL,
					body TEXT NOT NULL,
					PRIMARY KEY(trace_id, id)
				);
				CREATE INDEX IF NOT EXISTS trace_spans_order ON trace_spans(trace_id, seq);
				CREATE TABLE IF NOT EXISTS trace_blobs (
					trace_id TEXT NOT NULL,
					hash TEXT NOT NULL,
					body TEXT NOT NULL,
					PRIMARY KEY(trace_id, hash)
				);
				CREATE TABLE IF NOT EXISTS metrics (interval_ms INTEGER, series TEXT, body TEXT NOT NULL, PRIMARY KEY(interval_ms, series));`);
			const store = new TraceStore(path, db);
			store.prune();
			for (const record of store.unfinished()) {
				record.status = "interrupted"; record.revision++;
				const dirtySpans = new Set<string>();
				record.spans = record.spans.map((span) => {
					if (span.endedMs !== undefined) return span;
					dirtySpans.add(span.id);
					return { ...span, endedMs: Date.now(), interrupted: true };
				});
				store.save(record, { spans: dirtySpans, blobs: new Set() });
			}
			return store;
		} catch (error) { db.close(); throw error; }
	}
	private inTransaction(operation: () => void): void {
		this.db.exec("BEGIN IMMEDIATE");
		try { operation(); this.db.exec("COMMIT"); }
		catch (error) { try { this.db.exec("ROLLBACK"); } catch {} throw error; }
	}
	/** Persist a trace record; when `dirty` is supplied, only touched spans and new blobs are written. */
	save(record: LoomTraceRecord, dirty?: TraceDirty): void {
		let submission: unknown;
		if (dirty?.spans) {
			for (const span of record.spans) {
				if (dirty.spans.has(span.id) && span.name === "pi.durable.submit") { submission = span.attributes["submission.id"]; break; }
			}
		} else {
			submission = record.spans.find((span) => span.name === "pi.durable.submit")?.attributes["submission.id"];
		}
		this.inTransaction(() => {
			const result = this.db.prepare(`INSERT INTO traces (id, thread_id, at, updated_at, revision, status, submission_id, settlement, settlement_reason)
				VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET
				thread_id=excluded.thread_id, updated_at=excluded.updated_at, revision=excluded.revision, status=excluded.status,
				submission_id=COALESCE(excluded.submission_id, traces.submission_id),
				settlement=excluded.settlement, settlement_reason=excluded.settlement_reason
				WHERE excluded.revision > traces.revision`)
				.run(record.id, record.threadId, record.at, Date.now(), record.revision, record.status,
					typeof submission === "number" ? submission : null, record.settlement ?? null, record.settlementReason ?? null);
			if (result.changes === 0) return;
			const upsertSpan = this.db.prepare("INSERT INTO trace_spans (trace_id, id, seq, body) VALUES (?, ?, ?, ?) ON CONFLICT(trace_id, id) DO UPDATE SET seq=excluded.seq, body=excluded.body");
			if (dirty?.spans) {
				if (dirty.spans.size > 0) {
					for (let seq = 0; seq < record.spans.length; seq++) {
						const span = record.spans[seq]!;
						if (dirty.spans.has(span.id)) upsertSpan.run(record.id, span.id, seq, JSON.stringify(span));
					}
				}
			} else {
				this.db.prepare("DELETE FROM trace_spans WHERE trace_id=?").run(record.id);
				for (let seq = 0; seq < record.spans.length; seq++) {
					const span = record.spans[seq]!;
					upsertSpan.run(record.id, span.id, seq, JSON.stringify(span));
				}
			}
			const insertBlob = this.db.prepare("INSERT OR IGNORE INTO trace_blobs (trace_id, hash, body) VALUES (?, ?, ?)");
			if (dirty?.blobs) {
				if (dirty.blobs.size > 0 && record.blobs) {
					for (const hash of dirty.blobs) {
						const body = record.blobs[hash];
						if (body !== undefined) insertBlob.run(record.id, hash, body);
					}
				}
			} else {
				this.db.prepare("DELETE FROM trace_blobs WHERE trace_id=?").run(record.id);
				if (record.blobs) {
					for (const [hash, body] of Object.entries(record.blobs)) insertBlob.run(record.id, hash, body);
				}
			}
		});
	}
	get(id: string): LoomTraceRecord | undefined {
		const row = this.db.prepare("SELECT id, thread_id, at, revision, status, settlement, settlement_reason FROM traces WHERE id=? AND updated_at>=?")
			.get(id, Date.now() - TRACE_RETENTION_MS) as TraceMetaRow | undefined;
		return row ? this.assemble([row])[0] : undefined;
	}
	forSubmission(id: number): LoomTraceRecord | undefined {
		const row = this.db.prepare("SELECT id, thread_id, at, revision, status, settlement, settlement_reason FROM traces WHERE submission_id=? AND updated_at>=?")
			.get(id, Date.now() - TRACE_RETENTION_MS) as TraceMetaRow | undefined;
		return row ? this.assemble([row])[0] : undefined;
	}
	list(limit = 40, before?: { at: number; id: string }): LoomTraceRecord[] {
		if (!Number.isInteger(limit) || limit < 1 || limit > 200) throw new Error("Invalid trace page size");
		const cutoff = Date.now() - TRACE_RETENTION_MS;
		const rows = (before
			? this.db.prepare("SELECT id, thread_id, at, revision, status, settlement, settlement_reason FROM traces WHERE updated_at>=? AND (at < ? OR (at = ? AND id < ?)) ORDER BY at DESC, id DESC LIMIT ?").all(cutoff, before.at, before.at, before.id, limit)
			: this.db.prepare("SELECT id, thread_id, at, revision, status, settlement, settlement_reason FROM traces WHERE updated_at>=? ORDER BY at DESC, id DESC LIMIT ?").all(cutoff, limit)) as TraceMetaRow[];
		return this.assemble(rows);
	}
	/** Summaries only: browsing conversations never transfers every historical payload. */
	conversations(limit = 40, before?: { at: number; id: string }): LoomTraceConversation[] {
		if (!Number.isInteger(limit) || limit < 1 || limit > 200) throw new Error("Invalid conversation page size");
		const rows = this.db.prepare(`WITH retained AS (
			SELECT ${CONVERSATION_KEY} AS conversation, at, id, status FROM traces INDEXED BY traces_conversation WHERE updated_at>=?
		), grouped AS (
			SELECT conversation AS id, MAX(at) AS at, COUNT(*) AS count,
				CASE WHEN MAX(status='running') THEN 'running' ELSE
				(SELECT status FROM retained r WHERE r.conversation=t.conversation ORDER BY at DESC, id DESC LIMIT 1) END AS status
			FROM retained t GROUP BY conversation
		) SELECT * FROM grouped ${before ? "WHERE at < ? OR (at = ? AND id < ?)" : ""} ORDER BY at DESC, id DESC LIMIT ?`)
			.all(Date.now() - TRACE_RETENTION_MS, ...(before ? [before.at, before.at, before.id] : []), limit);
		return rows.map((row) => ({ id: String(row.id), at: Number(row.at), count: Number(row.count), status: row.status as LoomTraceStatus }));
	}
	conversation(id: string, limit = 40, before?: { at: number; id: string }): LoomTraceRecord[] {
		if (!Number.isInteger(limit) || limit < 1 || limit > 200) throw new Error("Invalid trace page size");
		const rows = this.db.prepare(`SELECT id, thread_id, at, revision, status, settlement, settlement_reason FROM traces INDEXED BY traces_conversation WHERE updated_at>=? AND ${CONVERSATION_KEY}=?
			${before ? "AND (at < ? OR (at = ? AND id < ?))" : ""} ORDER BY at DESC, id DESC LIMIT ?`)
			.all(Date.now() - TRACE_RETENTION_MS, id, ...(before ? [before.at, before.at, before.id] : []), limit) as TraceMetaRow[];
		return this.assemble(rows);
	}
	unfinished(): LoomTraceRecord[] {
		const rows = this.db.prepare("SELECT id, thread_id, at, revision, status, settlement, settlement_reason FROM traces WHERE status='running'").all() as TraceMetaRow[];
		return this.assemble(rows);
	}
	measure(metric: LoomTraceMetric): void {
		const series = metricSeries(metric);
		const previous = this.db.prepare("SELECT body FROM metrics WHERE interval_ms=? AND series=?").get(metric.intervalMs, series);
		metric = mergeMetric(previous ? JSON.parse(String(previous.body)) as LoomTraceMetric : undefined, metric);
		this.db.prepare("INSERT OR REPLACE INTO metrics VALUES (?, ?, ?)").run(metric.intervalMs, series, JSON.stringify(metric));
	}
	metrics(name: string): LoomTraceMetric[] {
		return this.db.prepare("SELECT body FROM metrics WHERE interval_ms>=? AND json_extract(body, '$.name')=? ORDER BY interval_ms").all(Date.now() - TRACE_RETENTION_MS, name)
			.map((row) => JSON.parse(String(row.body)) as LoomTraceMetric);
	}
	/** Bounded newest interval rows for the development viewer, independent of trace pagination. */
	listMetrics(limit = 200): LoomTraceMetric[] {
		if (!Number.isInteger(limit) || limit < 1 || limit > 200) throw new Error("Invalid metric page size");
		return this.db.prepare("SELECT body FROM metrics WHERE interval_ms>=? ORDER BY interval_ms DESC, series LIMIT ?").all(Date.now() - TRACE_RETENTION_MS, limit)
			.map((row) => JSON.parse(String(row.body)) as LoomTraceMetric);
	}
	prune(): void {
		const cutoff = Date.now() - TRACE_RETENTION_MS;
		this.inTransaction(() => {
			this.db.prepare("DELETE FROM trace_spans WHERE trace_id IN (SELECT id FROM traces WHERE updated_at<?)").run(cutoff);
			this.db.prepare("DELETE FROM trace_blobs WHERE trace_id IN (SELECT id FROM traces WHERE updated_at<?)").run(cutoff);
			this.db.prepare("DELETE FROM traces WHERE updated_at<?").run(cutoff);
			this.db.prepare("DELETE FROM metrics WHERE interval_ms<?").run(cutoff);
		});
	}
	private assemble(rows: readonly TraceMetaRow[]): LoomTraceRecord[] {
		if (rows.length === 0) return [];
		const placeholders = rows.map(() => "?").join(",");
		const ids = rows.map((row) => row.id);
		const spansByTrace = new Map<string, LoomTraceSpan[]>();
		for (const row of this.db.prepare(`SELECT trace_id, body FROM trace_spans WHERE trace_id IN (${placeholders}) ORDER BY seq ASC`).all(...ids) as { trace_id: string; body: string }[]) {
			let list = spansByTrace.get(row.trace_id);
			if (!list) { list = []; spansByTrace.set(row.trace_id, list); }
			list.push(JSON.parse(row.body) as LoomTraceSpan);
		}
		const blobsByTrace = new Map<string, Record<string, string>>();
		for (const row of this.db.prepare(`SELECT trace_id, hash, body FROM trace_blobs WHERE trace_id IN (${placeholders})`).all(...ids) as { trace_id: string; hash: string; body: string }[]) {
			let map = blobsByTrace.get(row.trace_id);
			if (!map) { map = {}; blobsByTrace.set(row.trace_id, map); }
			map[row.hash] = row.body;
		}
		return rows.map((row): LoomTraceRecord => {
			const blobs = blobsByTrace.get(row.id);
			return {
				id: row.id,
				threadId: row.thread_id,
				at: row.at,
				revision: row.revision,
				status: row.status,
				spans: spansByTrace.get(row.id) ?? [],
				...(blobs ? { blobs } : {}),
				...(row.settlement ? { settlement: row.settlement } : {}),
				...(row.settlement_reason !== null ? { settlementReason: row.settlement_reason } : {}),
			};
		});
	}
	close(): void { this.db.close(); }
}
