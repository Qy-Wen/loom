import { mediaDescriptionMarkdown, parseMediaDescriptionJson } from "../model/media-description.ts";
import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { createRequire } from "node:module";
import Database from "better-sqlite3";
import type { Asset, AssetType } from "../model/asset.ts";
import { normalizeTagName, type AssetTag, type Tag } from "../model/tag.ts";
import type { AssetEnrichment, EnrichmentData, EnrichmentStatus } from "../model/enrichment.ts";
import type { ImageVlmJobStatus, ImageVlmRecord } from "../model/image-vlm.ts";
import type { VideoVlmJobStatus, VideoVlmRecord } from "../model/video-vlm.ts";
import type { AudioWriteupJobStatus, AudioWriteupRecord } from "../model/audio-writeup.ts";
import type { ChunkHit } from "../model/hybrid.ts";
import { unpackAsarPath } from "../packaged-path.ts";
import { cosineDistance } from "../retrieval/rrf.ts";
import type {
	StoredTextChunk,
	TextChunkRole,
	TextEmbedJob,
	TextEmbedJobStatus,
} from "../model/text-embed.ts";
import {
	assertPropertyDefinition,
	assertPropertyValue,
	type AssetPropertyValue,
	type PropertyDefinition,
	type PropertyType,
} from "../model/property.ts";
import type { LibraryPaths } from "../library/paths.ts";
import { searchDocument } from "../retrieval/text.ts";
import { compileFtsQuery, ftsFormat, segmentForIndex } from "../retrieval/tokenize.ts";
import { migrate } from "./schema.ts";
import type { MetadataStore } from "./types.ts";

interface AssetRow {
	asset_id: string;
	relative_path: string;
	filename: string;
	type: string;
	size: number;
	created_at: number;
	modified_at: number;
	/** OS-assigned file identity; see Asset.fileSystemId. */
	file_system_id: string | null;
}

interface PropertyRow {
	property_id: string;
	name: string;
	type: PropertyType;
	created_at: number;
}

interface AssetPropertyRow {
	asset_id: string;
	property_id: string;
	type: PropertyType;
	value_text: string | null;
	value_number: number | null;
	value_boolean: number | null;
	value_date: string | null;
}

const VOLUME_ID_KEY = "volume_id";
/** `library_meta` key holding the tokenizing the FTS tables were built with. */
const FTS_FORMAT_KEY = "fts_format";
/** `library_meta` key marking `assets_fts.rowid` aligned with `assets.rowid` for O(log N) updates. */
const ASSETS_FTS_ROWID_KEY = "assets_fts_rowid";
const requireSqlite = createRequire(import.meta.url);

export class SqliteMetadataStore implements MetadataStore {
	private database: Database.Database | null = null;
	private vecLoaded = false;
	private vecNote: string | undefined;

	async open(paths: LibraryPaths): Promise<void> {
		await this.close();
		await mkdir(dirname(paths.metadataDb), { recursive: true });

		const database = new Database(paths.metadataDb);
		try {
			database.pragma("journal_mode = WAL");
			database.pragma("foreign_keys = ON");
			database.pragma("busy_timeout = 5000");
			const vec = loadSqliteVec(database);
			this.vecLoaded = vec.loaded;
			this.vecNote = vec.note;
			migrate(database);
			this.database = database;
			this.rebuildFtsIfStale();
		} catch (error) {
			database.close();
			throw error;
		}
	}

	sqliteVecNote(): string | undefined {
		return this.vecNote;
	}

	async close(): Promise<void> {
		const database = this.database;
		this.database = null;
		this.vecLoaded = false;
		this.vecNote = undefined;
		if (database?.open) database.close();
	}

	async upsertAsset(asset: Asset): Promise<void> {
		const database = this.requireDatabase();
		const upsert = database.transaction((value: Asset) => {
			// relative_path is unique. Removing a stale owner first mirrors the
			// in-memory store and lets an explicit rename preserve the asset UUID.
			const occupant = database
				.prepare("SELECT rowid, asset_id FROM assets WHERE relative_path = ? AND asset_id != ?")
				.get(value.relativePath, value.assetId) as { rowid: number; asset_id: string } | undefined;
			if (occupant) {
				this.deleteFtsByRowid(database, occupant.rowid);
				database.prepare("DELETE FROM assets WHERE rowid = ?").run(occupant.rowid);
			}
			database.prepare(`
				INSERT INTO assets (
					asset_id, relative_path, filename, type, size, created_at, modified_at, file_system_id
				) VALUES (
					@assetId, @relativePath, @filename, @type, @size, @createdAt, @modifiedAt, @fileSystemId
				)
				ON CONFLICT(asset_id) DO UPDATE SET
					relative_path = excluded.relative_path,
					filename = excluded.filename,
					type = excluded.type,
					size = excluded.size,
					created_at = excluded.created_at,
					modified_at = excluded.modified_at,
					file_system_id = excluded.file_system_id
			`).run({ ...value, fileSystemId: value.fileSystemId ?? null });
			this.refreshFts(database, value.assetId);
		});
		upsert(asset);
	}

	async getAsset(assetId: string): Promise<Asset | undefined> {
		const row = this.requireDatabase()
			.prepare("SELECT * FROM assets WHERE asset_id = ?")
			.get(assetId) as AssetRow | undefined;
		return row ? toAsset(row) : undefined;
	}

	async getAssetByPath(relativePath: string): Promise<Asset | undefined> {
		const row = this.requireDatabase()
			.prepare("SELECT * FROM assets WHERE relative_path = ?")
			.get(relativePath) as AssetRow | undefined;
		return row ? toAsset(row) : undefined;
	}

	async getAssetByFileSystemId(fileSystemId: string): Promise<Asset | undefined> {
		const row = this.requireDatabase()
			.prepare("SELECT * FROM assets WHERE file_system_id = ? LIMIT 1")
			.get(fileSystemId) as AssetRow | undefined;
		return row ? toAsset(row) : undefined;
	}

	async listAssets(): Promise<Asset[]> {
		const rows = this.requireDatabase()
			.prepare("SELECT * FROM assets ORDER BY relative_path COLLATE NOCASE, relative_path")
			.all() as AssetRow[];
		return rows.map(toAsset);
	}

	async replaceAssets(assets: Asset[], invalidatedAssetIds?: readonly string[]): Promise<void> {
		const database = this.requireDatabase();
		let needsFullFtsRebuild = false;
		const ftsRefreshIds: string[] = [];

		const replace = database.transaction((values: Asset[]) => {
			const existingRows = database
				.prepare("SELECT rowid, * FROM assets")
				.all() as Array<AssetRow & { rowid: number }>;
			const existingById = new Map(existingRows.map((row) => [row.asset_id, row]));
			const nextAssetIds = new Set(values.map((asset) => asset.assetId));

			const removed: Array<AssetRow & { rowid: number }> = [];
			for (const row of existingRows) {
				if (!nextAssetIds.has(row.asset_id)) removed.push(row);
			}

			const added: Asset[] = [];
			const changed: Asset[] = [];
			const pathChangedIds: string[] = [];
			const ftsDirtyIds = new Set<string>();
			for (const value of values) {
				const prior = existingById.get(value.assetId);
				if (!prior) {
					added.push(value);
					ftsDirtyIds.add(value.assetId);
					continue;
				}
				const fsId = value.fileSystemId ?? null;
				if (
					prior.relative_path === value.relativePath
					&& prior.filename === value.filename
					&& prior.type === value.type
					&& prior.size === value.size
					&& prior.created_at === value.createdAt
					&& prior.modified_at === value.modifiedAt
					&& prior.file_system_id === fsId
				) {
					continue;
				}
				changed.push(value);
				if (prior.relative_path !== value.relativePath) {
					pathChangedIds.push(value.assetId);
					ftsDirtyIds.add(value.assetId);
				} else if (prior.filename !== value.filename) {
					ftsDirtyIds.add(value.assetId);
				}
			}

			const validInvalidated = invalidatedAssetIds?.length
				? invalidatedAssetIds.filter((id) => nextAssetIds.has(id))
				: [];
			for (const id of validInvalidated) ftsDirtyIds.add(id);

			if (added.length === 0 && changed.length === 0 && removed.length === 0 && validInvalidated.length === 0) {
				return;
			}

			// Delete removed assets first so their relative_path slots are freed before upserts.
			if (removed.length > 0) {
				const removeFts = database.prepare("DELETE FROM assets_fts WHERE rowid = ?");
				const remove = database.prepare("DELETE FROM assets WHERE rowid = ?");
				for (const row of removed) {
					removeFts.run(row.rowid);
					remove.run(row.rowid);
				}
			}

			// Stage only path-changed rows in the ignored .loom namespace so two assets can
			// exchange paths without violating the unique relative_path constraint.
			if (pathChangedIds.length > 0) {
				const stage = database.prepare("UPDATE assets SET relative_path = '.loom/__reconcile__/' || asset_id WHERE asset_id = ?");
				for (const assetId of pathChangedIds) stage.run(assetId);
			}

			if (added.length > 0 || changed.length > 0) {
				const upsert = database.prepare(`
					INSERT INTO assets (
						asset_id, relative_path, filename, type, size, created_at, modified_at, file_system_id
					) VALUES (
						@assetId, @relativePath, @filename, @type, @size, @createdAt, @modifiedAt, @fileSystemId
					)
					ON CONFLICT(asset_id) DO UPDATE SET
						relative_path = excluded.relative_path,
						filename = excluded.filename,
						type = excluded.type,
						size = excluded.size,
						created_at = excluded.created_at,
						modified_at = excluded.modified_at,
						file_system_id = excluded.file_system_id
				`);
				for (const value of added) upsert.run({ ...value, fileSystemId: value.fileSystemId ?? null });
				for (const value of changed) upsert.run({ ...value, fileSystemId: value.fileSystemId ?? null });
			}

			if (validInvalidated.length > 0) {
				for (const table of ["asset_metadata", "text_embed_jobs", "text_chunks"]) {
					const clear = database.prepare(`DELETE FROM ${table} WHERE asset_id = ?`);
					for (const assetId of validInvalidated) clear.run(assetId);
				}
			}
			if (removed.length > 0) deleteUnusedTags(database);

			if (ftsDirtyIds.size > 500) {
				needsFullFtsRebuild = true;
			} else {
				for (const assetId of ftsDirtyIds) ftsRefreshIds.push(assetId);
			}
		});

		replace(assets);
		if (needsFullFtsRebuild) {
			this.rebuildFts();
		} else if (ftsRefreshIds.length > 0) {
			database.transaction(() => {
				for (const assetId of ftsRefreshIds) this.refreshFts(database, assetId);
			})();
		}
	}

	async removeAsset(assetId: string): Promise<void> {
		const database = this.requireDatabase();
		const row = database.prepare("SELECT rowid FROM assets WHERE asset_id = ?").get(assetId) as { rowid: number } | undefined;
		if (row) this.deleteFtsByRowid(database, row.rowid);
		database.prepare("DELETE FROM assets WHERE asset_id = ?").run(assetId);
		deleteUnusedTags(database);
	}

	async listFavoriteIds(): Promise<string[]> {
		const rows = this.requireDatabase()
			.prepare("SELECT asset_id FROM favorites ORDER BY created_at DESC, asset_id")
			.all() as Array<{ asset_id: string }>;
		return rows.map((row) => row.asset_id);
	}

	async setFavorite(assetId: string, favorite: boolean): Promise<void> {
		const database = this.requireDatabase();
		const asset = database.prepare("SELECT asset_id FROM assets WHERE asset_id = ?").get(assetId);
		if (!asset) throw new Error("Asset not found");
		if (favorite) {
			const latest = database.prepare("SELECT COALESCE(MAX(created_at), 0) AS created_at FROM favorites").get() as { created_at: number };
			database
				.prepare("INSERT INTO favorites (asset_id, created_at) VALUES (?, ?) ON CONFLICT(asset_id) DO UPDATE SET created_at = excluded.created_at")
				.run(assetId, Math.max(Date.now(), latest.created_at + 1));
			return;
		}
		database.prepare("DELETE FROM favorites WHERE asset_id = ?").run(assetId);
	}

	async listTags(): Promise<Tag[]> {
		const rows = this.requireDatabase()
			.prepare("SELECT tag_id, name FROM tags ORDER BY name COLLATE NOCASE, tag_id")
			.all() as Array<{ tag_id: string; name: string }>;
		return rows.map((row) => ({ tagId: row.tag_id, name: row.name }));
	}

	async listAssetTags(): Promise<AssetTag[]> {
		const rows = this.requireDatabase()
			.prepare("SELECT asset_id, tag_id, created_at FROM asset_tags ORDER BY created_at, asset_id, tag_id")
			.all() as Array<{ asset_id: string; tag_id: string; created_at: number }>;
		return rows.map((row) => ({ assetId: row.asset_id, tagId: row.tag_id, createdAt: row.created_at }));
	}

	async addAssetTag(assetId: string, name: string): Promise<void> {
		const display = normalizeTagName(name);
		const database = this.requireDatabase();
		const asset = database.prepare("SELECT asset_id FROM assets WHERE asset_id = ?").get(assetId);
		if (!asset) throw new Error("Asset not found");
		const existing = database
			.prepare("SELECT tag_id FROM tags WHERE name = ? COLLATE NOCASE")
			.get(display) as { tag_id: string } | undefined;
		const tagId = existing?.tag_id ?? randomUUID();
		if (!existing) {
			database.prepare("INSERT INTO tags (tag_id, name, created_at) VALUES (?, ?, ?)").run(tagId, display, Date.now());
		}
		const linked = database.prepare("SELECT 1 AS hit FROM asset_tags WHERE asset_id = ? AND tag_id = ?").get(assetId, tagId);
		if (linked) return;
		const latest = database
			.prepare("SELECT COALESCE(MAX(created_at), 0) AS created_at FROM asset_tags WHERE asset_id = ?")
			.get(assetId) as { created_at: number };
		database
			.prepare("INSERT INTO asset_tags (asset_id, tag_id, created_at) VALUES (?, ?, ?)")
			.run(assetId, tagId, Math.max(Date.now(), latest.created_at + 1));
	}

	async removeAssetTag(assetId: string, tagId: string): Promise<void> {
		const database = this.requireDatabase();
		database.prepare("DELETE FROM asset_tags WHERE asset_id = ? AND tag_id = ?").run(assetId, tagId);
		deleteUnusedTags(database);
	}

	async getLibraryVolumeId(): Promise<string | undefined> {
		const row = this.requireDatabase()
			.prepare("SELECT value FROM library_meta WHERE key = ?")
			.get(VOLUME_ID_KEY) as { value: string } | undefined;
		return row?.value;
	}

	async setLibraryVolumeId(volumeId: string): Promise<void> {
		this.requireDatabase()
			.prepare("INSERT INTO library_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
			.run(VOLUME_ID_KEY, volumeId);
	}

	async createProperty(property: PropertyDefinition): Promise<void> {
		assertPropertyDefinition(property);
		this.requireDatabase()
			.prepare("INSERT INTO properties (property_id, name, type, created_at) VALUES (?, ?, ?, ?)")
			.run(property.propertyId, property.name, property.type, property.createdAt);
	}

	async updateProperty(property: PropertyDefinition): Promise<void> {
		assertPropertyDefinition(property);
		const database = this.requireDatabase();
		const previous = await this.getProperty(property.propertyId);
		if (!previous) throw new Error("Property not found");
		if (previous.type !== property.type) {
			const count = database
				.prepare("SELECT COUNT(*) AS count FROM asset_properties WHERE property_id = ?")
				.get(property.propertyId) as { count: number };
			if (count.count > 0) throw new Error("Cannot change the type of a property that has values");
		}
		database
			.prepare("UPDATE properties SET name = ?, type = ? WHERE property_id = ?")
			.run(property.name, property.type, property.propertyId);
	}

	async getProperty(propertyId: string): Promise<PropertyDefinition | undefined> {
		const row = this.requireDatabase()
			.prepare("SELECT * FROM properties WHERE property_id = ?")
			.get(propertyId) as PropertyRow | undefined;
		return row ? toProperty(row) : undefined;
	}

	async listProperties(): Promise<PropertyDefinition[]> {
		const rows = this.requireDatabase()
			.prepare("SELECT * FROM properties ORDER BY name COLLATE NOCASE, name")
			.all() as PropertyRow[];
		return rows.map(toProperty);
	}

	async removeProperty(propertyId: string): Promise<void> {
		const database = this.requireDatabase();
		const rows = database
			.prepare("SELECT asset_id FROM asset_properties WHERE property_id = ?")
			.all(propertyId) as Array<{ asset_id: string }>;
		database.prepare("DELETE FROM properties WHERE property_id = ?").run(propertyId);
		for (const { asset_id: assetId } of rows) this.refreshFts(database, assetId);
	}

	async setAssetProperty(value: AssetPropertyValue): Promise<void> {
		const database = this.requireDatabase();
		const property = await this.getProperty(value.propertyId);
		if (!property) throw new Error("Property not found");
		if (!await this.getAsset(value.assetId)) throw new Error("Asset not found");
		assertPropertyValue(property.type, value.value);
		const columns = propertyValueColumns(property.type, value.value);
		database.prepare(`
			INSERT INTO asset_properties (
				asset_id, property_id, value_text, value_number, value_boolean, value_date
			) VALUES (
				@assetId, @propertyId, @valueText, @valueNumber, @valueBoolean, @valueDate
			)
			ON CONFLICT(asset_id, property_id) DO UPDATE SET
				value_text = excluded.value_text,
				value_number = excluded.value_number,
				value_boolean = excluded.value_boolean,
				value_date = excluded.value_date
		`).run({ ...value, ...columns });
		this.refreshFts(database, value.assetId);
	}

	async listAssetProperties(assetId: string): Promise<AssetPropertyValue[]> {
		const rows = this.requireDatabase().prepare(`
			SELECT ap.*, p.type
			FROM asset_properties ap
			JOIN properties p ON p.property_id = ap.property_id
			WHERE ap.asset_id = ?
			ORDER BY p.name COLLATE NOCASE, p.name
		`).all(assetId) as AssetPropertyRow[];
		return rows.map(toAssetProperty);
	}

	async listAllAssetProperties(): Promise<AssetPropertyValue[]> {
		const rows = this.requireDatabase().prepare(`
			SELECT ap.*, p.type
			FROM asset_properties ap
			JOIN properties p ON p.property_id = ap.property_id
			ORDER BY ap.asset_id, p.name COLLATE NOCASE, p.name
		`).all() as AssetPropertyRow[];
		return rows.map(toAssetProperty);
	}

	async removeAssetProperty(assetId: string, propertyId: string): Promise<void> {
		const database = this.requireDatabase();
		database.prepare("DELETE FROM asset_properties WHERE asset_id = ? AND property_id = ?").run(assetId, propertyId);
		this.refreshFts(database, assetId);
	}

	async getAssetEnrichment(assetId: string): Promise<AssetEnrichment | undefined> {
		const row = this.requireDatabase()
			.prepare("SELECT * FROM asset_metadata WHERE asset_id = ?")
			.get(assetId) as AssetMetadataRow | undefined;
		return row ? toEnrichment(row) : undefined;
	}

	async listAssetEnrichments(): Promise<AssetEnrichment[]> {
		const rows = this.requireDatabase()
			.prepare("SELECT * FROM asset_metadata")
			.all() as AssetMetadataRow[];
		return rows.map(toEnrichment);
	}

	async upsertAssetEnrichment(record: AssetEnrichment): Promise<void> {
		if (!await this.getAsset(record.assetId)) throw new Error("Asset not found");
		this.requireDatabase().prepare(`
			INSERT INTO asset_metadata (
				asset_id, version, source_modified_at, status, error, data
			) VALUES (
				@assetId, @version, @sourceModifiedAt, @status, @error, @data
			)
			ON CONFLICT(asset_id) DO UPDATE SET
				version = excluded.version,
				source_modified_at = excluded.source_modified_at,
				status = excluded.status,
				error = excluded.error,
				data = excluded.data
		`).run({
			assetId: record.assetId,
			version: record.version,
			sourceModifiedAt: record.sourceModifiedAt,
			status: record.status,
			error: record.error ?? null,
			data: record.data ? JSON.stringify(record.data) : null,
		});
		this.refreshFts(this.requireDatabase(), record.assetId);
	}

	async recoverInterruptedJobs(): Promise<void> {
		const database = this.requireDatabase();
		database.transaction(() => {
			for (const [table, status] of [
				["text_embed_jobs", "embedding"], ["image_vlm", "describing"],
				["video_vlm", "describing"], ["audio_writeup", "describing"],
			]) {
				database.prepare(`UPDATE ${table} SET status = 'failed', error = ?, updated_at = ? WHERE status = ?`)
					.run("Library operation interrupted; retry to continue", Date.now(), status);
			}
		})();
	}

	async getTextEmbedJob(assetId: string): Promise<TextEmbedJob | undefined> {
		const row = this.requireDatabase()
			.prepare("SELECT * FROM text_embed_jobs WHERE asset_id = ?")
			.get(assetId) as TextEmbedJobRow | undefined;
		return row ? toTextEmbedJob(row) : undefined;
	}

	async upsertTextEmbedJob(job: TextEmbedJob): Promise<void> {
		if (!await this.getAsset(job.assetId)) throw new Error("Asset not found");
		this.requireDatabase().prepare(`
			INSERT INTO text_embed_jobs (
				asset_id, status, model_id, source_modified_at, error, child_count, parent_count, updated_at
			) VALUES (
				@assetId, @status, @modelId, @sourceModifiedAt, @error, @childCount, @parentCount, @updatedAt
			)
			ON CONFLICT(asset_id) DO UPDATE SET
				status = excluded.status,
				model_id = excluded.model_id,
				source_modified_at = excluded.source_modified_at,
				error = excluded.error,
				child_count = excluded.child_count,
				parent_count = excluded.parent_count,
				updated_at = excluded.updated_at
		`).run({
			assetId: job.assetId,
			status: job.status,
			modelId: job.modelId ?? null,
			sourceModifiedAt: job.sourceModifiedAt,
			error: job.error ?? null,
			childCount: job.childCount,
			parentCount: job.parentCount,
			updatedAt: job.updatedAt,
		});
	}

	async replaceTextChunks(assetId: string, chunks: StoredTextChunk[]): Promise<void> {
		if (!await this.getAsset(assetId)) throw new Error("Asset not found");
		const database = this.requireDatabase();
		const replace = database.transaction((values: StoredTextChunk[]) => {
			database.prepare("DELETE FROM text_chunks WHERE asset_id = ? AND role = 'child'").run(assetId);
			database.prepare("DELETE FROM text_chunks WHERE asset_id = ? AND role = 'parent'").run(assetId);
			const insert = database.prepare(`
				INSERT INTO text_chunks (
					chunk_id, asset_id, parent_id, role, start_offset, end_offset, text, token_count, embedding, model_id
				) VALUES (
					@chunkId, @assetId, @parentId, @role, @startOffset, @endOffset, @text, @tokenCount, @embedding, @modelId
				)
			`);
			// Deleting a child fires a trigger that drops its full-text row; writing one is done here
			// because the text is segmented in JavaScript. The row id ties the two tables together.
			const indexChild = database.prepare("INSERT INTO chunks_fts (rowid, body) VALUES (?, ?)");
			for (const chunk of values.filter((value) => value.role === "parent")) insert.run(toChunkParams(chunk));
			for (const chunk of values.filter((value) => value.role === "child")) {
				const { lastInsertRowid } = insert.run(toChunkParams(chunk));
				if (chunk.text.trim().length > 0) indexChild.run(lastInsertRowid, segmentForIndex(chunk.text));
			}
		});
		replace(chunks);
	}

	async listTextChunks(assetId: string): Promise<StoredTextChunk[]> {
		const rows = this.requireDatabase()
			.prepare("SELECT * FROM text_chunks WHERE asset_id = ? ORDER BY start_offset, role DESC, chunk_id")
			.all(assetId) as TextChunkRow[];
		return rows.map(toStoredChunk);
	}

	async getImageVlm(assetId: string): Promise<ImageVlmRecord | undefined> {
		const row = this.requireDatabase()
			.prepare("SELECT * FROM image_vlm WHERE asset_id = ?")
			.get(assetId) as ImageVlmRow | undefined;
		return row ? toImageVlm(row) : undefined;
	}

	async upsertImageVlm(record: ImageVlmRecord): Promise<void> {
		if (!await this.getAsset(record.assetId)) throw new Error("Asset not found");
		this.requireDatabase().prepare(`
			INSERT INTO image_vlm (
				asset_id, status, model_id, source_modified_at, error, description_json, updated_at
			) VALUES (
				@assetId, @status, @modelId, @sourceModifiedAt, @error, @description_json, @updatedAt
			)
			ON CONFLICT(asset_id) DO UPDATE SET
				status = excluded.status,
				model_id = excluded.model_id,
				source_modified_at = excluded.source_modified_at,
				error = excluded.error,
				description_json = excluded.description_json,
				updated_at = excluded.updated_at
		`).run({
			assetId: record.assetId,
			status: record.status,
			modelId: record.modelId ?? null,
			sourceModifiedAt: record.sourceModifiedAt,
			error: record.error ?? null,
			description_json: record.description ? JSON.stringify(record.description) : null,
			updatedAt: record.updatedAt,
		});
		this.refreshFts(this.requireDatabase(), record.assetId);
	}

	async getVideoVlm(assetId: string): Promise<VideoVlmRecord | undefined> {
		const row = this.requireDatabase()
			.prepare("SELECT * FROM video_vlm WHERE asset_id = ?")
			.get(assetId) as VideoVlmRow | undefined;
		return row ? toVideoVlm(row) : undefined;
	}

	async upsertVideoVlm(record: VideoVlmRecord): Promise<void> {
		if (!await this.getAsset(record.assetId)) throw new Error("Asset not found");
		this.requireDatabase().prepare(`
			INSERT INTO video_vlm (
				asset_id, status, model_id, source_modified_at, error, description_json, updated_at
			) VALUES (
				@assetId, @status, @modelId, @sourceModifiedAt, @error, @description_json, @updatedAt
			)
			ON CONFLICT(asset_id) DO UPDATE SET
				status = excluded.status,
				model_id = excluded.model_id,
				source_modified_at = excluded.source_modified_at,
				error = excluded.error,
				description_json = excluded.description_json,
				updated_at = excluded.updated_at
		`).run({
			assetId: record.assetId,
			status: record.status,
			modelId: record.modelId ?? null,
			sourceModifiedAt: record.sourceModifiedAt,
			error: record.error ?? null,
			description_json: record.description ? JSON.stringify(record.description) : null,
			updatedAt: record.updatedAt,
		});
		this.refreshFts(this.requireDatabase(), record.assetId);
	}

	async getAudioWriteup(assetId: string): Promise<AudioWriteupRecord | undefined> {
		const row = this.requireDatabase()
			.prepare("SELECT * FROM audio_writeup WHERE asset_id = ?")
			.get(assetId) as AudioWriteupRow | undefined;
		return row ? toAudioWriteup(row) : undefined;
	}

	async upsertAudioWriteup(record: AudioWriteupRecord): Promise<void> {
		if (!await this.getAsset(record.assetId)) throw new Error("Asset not found");
		this.requireDatabase().prepare(`
			INSERT INTO audio_writeup (
				asset_id, status, model_id, source_modified_at, error, description_json, updated_at
			) VALUES (
				@assetId, @status, @modelId, @sourceModifiedAt, @error, @description_json, @updatedAt
			)
			ON CONFLICT(asset_id) DO UPDATE SET
				status = excluded.status,
				model_id = excluded.model_id,
				source_modified_at = excluded.source_modified_at,
				error = excluded.error,
				description_json = excluded.description_json,
				updated_at = excluded.updated_at
		`).run({
			assetId: record.assetId,
			status: record.status,
			modelId: record.modelId ?? null,
			sourceModifiedAt: record.sourceModifiedAt,
			error: record.error ?? null,
			description_json: record.description ? JSON.stringify(record.description) : null,
			updatedAt: record.updatedAt,
		});
		this.refreshFts(this.requireDatabase(), record.assetId);
	}

	async searchAssetIds(query: string): Promise<string[]> {
		const match = compileFtsQuery(query);
		if (!match) return [];
		const rows = this.requireDatabase()
			.prepare("SELECT asset_id FROM assets_fts WHERE assets_fts MATCH ? ORDER BY rank")
			.all(match) as Array<{ asset_id: string }>;
		return rows.map((row) => row.asset_id);
	}

	async countIndexedAssets(): Promise<number> {
		const row = this.requireDatabase()
			.prepare("SELECT COUNT(DISTINCT asset_id) AS count FROM text_chunks WHERE role = 'child'")
			.get() as { count: number };
		return row.count;
	}

	async searchChunksFts(query: string, limit: number): Promise<ChunkHit[]> {
		const match = compileFtsQuery(query);
		const cap = Math.max(0, Math.trunc(limit));
		if (!match || cap === 0) return [];
		const rows = this.requireDatabase().prepare(`
			SELECT
				c.chunk_id AS chunkId,
				c.asset_id AS assetId,
				c.parent_id AS parentId,
				c.start_offset AS startOffset,
				c.text AS text,
				p.text AS parentText
			FROM chunks_fts
			JOIN text_chunks c ON c.rowid = chunks_fts.rowid
			LEFT JOIN text_chunks p ON p.chunk_id = c.parent_id
			WHERE chunks_fts MATCH ?
			ORDER BY chunks_fts.rank
			LIMIT ?
		`).all(match, cap) as Array<{
			chunkId: string;
			assetId: string;
			parentId: string | null;
			startOffset: number;
			text: string;
			parentText: string | null;
		}>;
		return rows.map((row) => ({
			chunkId: row.chunkId,
			assetId: row.assetId,
			parentId: row.parentId,
			startOffset: row.startOffset,
			text: row.text,
			parentText: row.parentText ?? undefined,
		}));
	}

	async searchNearestChildren(vector: number[], limit: number): Promise<ChunkHit[]> {
		const cap = Math.max(0, Math.trunc(limit));
		if (cap === 0 || vector.length === 0) return [];
		if (this.vecLoaded) {
			try {
				return this.searchNearestWithVec(vector, cap);
			} catch {
				return this.searchNearestInJs(vector, cap);
			}
		}
		return this.searchNearestInJs(vector, cap);
	}

	private searchNearestWithVec(vector: number[], limit: number): ChunkHit[] {
		const query = Buffer.from(new Float32Array(vector).buffer);
		const byteLength = vector.length * 4;
		const rows = this.requireDatabase().prepare(`
			SELECT
				c.chunk_id AS chunkId,
				c.asset_id AS assetId,
				c.parent_id AS parentId,
				c.start_offset AS startOffset,
				c.text AS text,
				p.text AS parentText,
				vec_distance_cosine(c.embedding, ?) AS dist
			FROM text_chunks c
			LEFT JOIN text_chunks p ON p.chunk_id = c.parent_id
			WHERE c.role = 'child'
				AND c.embedding IS NOT NULL
				AND length(c.embedding) = ?
			ORDER BY dist ASC
			LIMIT ?
		`).all(query, byteLength, limit) as Array<{
			chunkId: string;
			assetId: string;
			parentId: string | null;
			startOffset: number;
			text: string;
			parentText: string | null;
			dist: number;
		}>;
		return rows.filter((row) => Number.isFinite(row.dist)).map((row) => ({
			chunkId: row.chunkId,
			assetId: row.assetId,
			parentId: row.parentId,
			startOffset: row.startOffset,
			text: row.text,
			parentText: row.parentText ?? undefined,
		}));
	}

	private searchNearestInJs(vector: number[], limit: number): ChunkHit[] {
		const rows = this.requireDatabase().prepare(`
			SELECT
				c.chunk_id AS chunkId,
				c.asset_id AS assetId,
				c.parent_id AS parentId,
				c.start_offset AS startOffset,
				c.text AS text,
				c.embedding AS embedding,
				p.text AS parentText
			FROM text_chunks c
			LEFT JOIN text_chunks p ON p.chunk_id = c.parent_id
			WHERE c.role = 'child' AND c.embedding IS NOT NULL
		`).all() as Array<{
			chunkId: string;
			assetId: string;
			parentId: string | null;
			startOffset: number;
			text: string;
			embedding: Buffer;
			parentText: string | null;
		}>;
		const hits = rows.flatMap((row) => {
			const embedding = blobToEmbedding(row.embedding);
			if (!embedding || embedding.length !== vector.length) return [];
			return [{
				chunkId: row.chunkId,
				assetId: row.assetId,
				parentId: row.parentId,
				startOffset: row.startOffset,
				text: row.text,
				parentText: row.parentText ?? undefined,
				distance: cosineDistance(vector, embedding),
			}];
		});
		hits.sort((left, right) => left.distance - right.distance || left.chunkId.localeCompare(right.chunkId));
		return hits.slice(0, limit).map(({ distance: _distance, ...hit }) => hit);
	}

	/**
	 * Rebuild a full-text table that is missing rows, or all of them when they were written under
	 * a different tokenizing (see `ftsFormat`). Counts alone cannot tell a re-tokenized index apart.
	 */
	private rebuildFtsIfStale(): void {
		const database = this.requireDatabase();
		const count = (sql: string) => (database.prepare(sql).get() as { count: number }).count;
		const meta = (key: string) => (database.prepare("SELECT value FROM library_meta WHERE key = ?").get(key) as { value: string } | undefined)?.value;
		const setMeta = (key: string, value: string) => database
			.prepare("INSERT INTO library_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
			.run(key, value);
		const stored = meta(FTS_FORMAT_KEY);
		const outdated = stored !== ftsFormat();
		const rowidAligned = meta(ASSETS_FTS_ROWID_KEY) === "1";
		if (outdated || !rowidAligned || count("SELECT COUNT(*) AS count FROM assets") !== count("SELECT COUNT(*) AS count FROM assets_fts")) {
			this.rebuildFts();
			setMeta(ASSETS_FTS_ROWID_KEY, "1");
		}
		const children = count("SELECT COUNT(*) AS count FROM text_chunks WHERE role = 'child' AND trim(text) != ''");
		if (outdated || children !== count("SELECT COUNT(*) AS count FROM chunks_fts")) this.rebuildChunksFts();
		if (outdated) {
			setMeta(FTS_FORMAT_KEY, ftsFormat());
		}
	}

	private rebuildFts(): void {
		const database = this.requireDatabase();
		database.transaction(() => {
			database.exec("DELETE FROM assets_fts");
			const assets = database
				.prepare("SELECT rowid, * FROM assets")
				.all() as Array<AssetRow & { rowid: number }>;
			if (assets.length === 0) return;

			const propsByAsset = new Map<string, Array<AssetPropertyValue["value"]>>();
			for (const row of database.prepare(`
				SELECT ap.*, p.type
				FROM asset_properties ap
				JOIN properties p ON p.property_id = ap.property_id
			`).all() as AssetPropertyRow[]) {
				const value = toAssetProperty(row).value;
				const list = propsByAsset.get(row.asset_id);
				if (list) list.push(value);
				else propsByAsset.set(row.asset_id, [value]);
			}

			const enrichmentByAsset = new Map<string, AssetEnrichment>();
			for (const row of database.prepare("SELECT * FROM asset_metadata").all() as AssetMetadataRow[]) {
				enrichmentByAsset.set(row.asset_id, toEnrichment(row));
			}

			const writeupByAsset = new Map<string, string>();
			for (const table of ["audio_writeup", "video_vlm", "image_vlm"] as const) {
				for (const row of database
					.prepare(`SELECT asset_id, status, description_json FROM ${table} WHERE status = 'ready'`)
					.all() as Array<{ asset_id: string; status: "ready"; description_json: string | null }>) {
					const markdown = readyMarkdown(row);
					if (markdown) writeupByAsset.set(row.asset_id, markdown);
				}
			}

			const insert = database.prepare("INSERT INTO assets_fts (rowid, asset_id, body) VALUES (?, ?, ?)");
			for (const asset of assets) {
				insert.run(
					asset.rowid,
					asset.asset_id,
					segmentForIndex(searchDocument(
						asset.filename,
						asset.relative_path,
						propsByAsset.get(asset.asset_id) ?? [],
						enrichmentByAsset.get(asset.asset_id),
						writeupByAsset.get(asset.asset_id),
					)),
				);
			}
		})();
	}

	private rebuildChunksFts(): void {
		const database = this.requireDatabase();
		database.transaction(() => {
			database.exec("DELETE FROM chunks_fts");
			const insert = database.prepare("INSERT INTO chunks_fts (rowid, body) VALUES (?, ?)");
			// Read everything first: a connection cannot write while a query is still iterating.
			const rows = database
				.prepare("SELECT rowid AS id, text FROM text_chunks WHERE role = 'child' AND trim(text) != ''")
				.all() as Array<{ id: number; text: string }>;
			for (const row of rows) insert.run(row.id, segmentForIndex(row.text));
		})();
	}

	private refreshFts(database: Database.Database, assetId: string): void {
		const asset = database
			.prepare("SELECT rowid, * FROM assets WHERE asset_id = ?")
			.get(assetId) as (AssetRow & { rowid: number }) | undefined;
		if (!asset) {
			database.prepare("DELETE FROM assets_fts WHERE asset_id = ?").run(assetId);
			return;
		}
		this.deleteFtsByRowid(database, asset.rowid);
		const values = (database.prepare(`
			SELECT ap.*, p.type
			FROM asset_properties ap
			JOIN properties p ON p.property_id = ap.property_id
			WHERE ap.asset_id = ?
		`).all(assetId) as AssetPropertyRow[]).map((row) => toAssetProperty(row).value);
		const enrichmentRow = database
			.prepare("SELECT * FROM asset_metadata WHERE asset_id = ?")
			.get(assetId) as AssetMetadataRow | undefined;
		const vlmRow = database
			.prepare("SELECT status, description_json FROM image_vlm WHERE asset_id = ?")
			.get(assetId) as { status: ImageVlmJobStatus; description_json: string | null } | undefined;
		const videoRow = database
			.prepare("SELECT status, description_json FROM video_vlm WHERE asset_id = ?")
			.get(assetId) as { status: VideoVlmJobStatus; description_json: string | null } | undefined;
		const audioRow = database
			.prepare("SELECT status, description_json FROM audio_writeup WHERE asset_id = ?")
			.get(assetId) as { status: AudioWriteupJobStatus; description_json: string | null } | undefined;
		database.prepare("INSERT INTO assets_fts (rowid, asset_id, body) VALUES (?, ?, ?)").run(
			asset.rowid,
			assetId,
			segmentForIndex(searchDocument(
				asset.filename,
				asset.relative_path,
				values,
				enrichmentRow ? toEnrichment(enrichmentRow) : undefined,
				readyMarkdown(vlmRow) ?? readyMarkdown(videoRow) ?? readyMarkdown(audioRow),
			)),
		);
	}

	private deleteFtsByRowid(database: Database.Database, rowid: number): void {
		database.prepare("DELETE FROM assets_fts WHERE rowid = ?").run(rowid);
	}

	private requireDatabase(): Database.Database {
		if (!this.database?.open) throw new Error("Metadata store is not open");
		return this.database;
	}
}

function toAsset(row: AssetRow): Asset {
	return {
		assetId: row.asset_id,
		relativePath: row.relative_path,
		filename: row.filename,
		type: row.type as AssetType,
		size: row.size,
		createdAt: row.created_at,
		modifiedAt: row.modified_at,
		// OS filesystem identity (dev+ino / Windows file index), not Loom's UUID.
		fileSystemId: row.file_system_id,
	};
}

function toProperty(row: PropertyRow): PropertyDefinition {
	return {
		propertyId: row.property_id,
		name: row.name,
		type: row.type,
		createdAt: row.created_at,
	};
}

function propertyValueColumns(
	type: PropertyType,
	value: string | number | boolean,
): { valueText: string | null; valueNumber: number | null; valueBoolean: number | null; valueDate: string | null } {
	return {
		valueText: type === "text" ? value as string : null,
		valueNumber: type === "number" ? value as number : null,
		valueBoolean: type === "boolean" ? Number(value) : null,
		valueDate: type === "date" ? value as string : null,
	};
}

interface AssetMetadataRow {
	asset_id: string;
	version: number;
	source_modified_at: number;
	status: EnrichmentStatus;
	error: string | null;
	data: string | null;
}

function toEnrichment(row: AssetMetadataRow): AssetEnrichment {
	return {
		assetId: row.asset_id,
		version: row.version,
		sourceModifiedAt: row.source_modified_at,
		status: row.status,
		error: row.error ?? undefined,
		data: row.data ? JSON.parse(row.data) as EnrichmentData : undefined,
	};
}

function toAssetProperty(row: AssetPropertyRow): AssetPropertyValue {
	let value: string | number | boolean | null;
	if (row.type === "text") value = row.value_text;
	else if (row.type === "number") value = row.value_number;
	else if (row.type === "boolean") value = row.value_boolean === null ? null : row.value_boolean === 1;
	else value = row.value_date;
	if (value === null) throw new Error(`Property ${row.property_id} has no ${row.type} value`);
	return { assetId: row.asset_id, propertyId: row.property_id, value };
}

interface TextEmbedJobRow {
	asset_id: string;
	status: TextEmbedJobStatus;
	model_id: string | null;
	source_modified_at: number;
	error: string | null;
	child_count: number;
	parent_count: number;
	updated_at: number;
}

interface TextChunkRow {
	chunk_id: string;
	asset_id: string;
	parent_id: string | null;
	role: TextChunkRole;
	start_offset: number;
	end_offset: number;
	text: string;
	token_count: number;
	embedding: Buffer | null;
	model_id: string | null;
}

function toTextEmbedJob(row: TextEmbedJobRow): TextEmbedJob {
	return {
		assetId: row.asset_id,
		status: row.status,
		modelId: row.model_id ?? undefined,
		sourceModifiedAt: row.source_modified_at,
		error: row.error ?? undefined,
		childCount: row.child_count,
		parentCount: row.parent_count,
		updatedAt: row.updated_at,
	};
}

function toStoredChunk(row: TextChunkRow): StoredTextChunk {
	return {
		chunkId: row.chunk_id,
		assetId: row.asset_id,
		parentId: row.parent_id,
		role: row.role,
		startOffset: row.start_offset,
		endOffset: row.end_offset,
		text: row.text,
		tokenCount: row.token_count,
		embedding: blobToEmbedding(row.embedding),
		modelId: row.model_id ?? undefined,
	};
}

function toChunkParams(chunk: StoredTextChunk): Record<string, string | number | Buffer | null> {
	return {
		chunkId: chunk.chunkId,
		assetId: chunk.assetId,
		parentId: chunk.parentId,
		role: chunk.role,
		startOffset: chunk.startOffset,
		endOffset: chunk.endOffset,
		text: chunk.text,
		tokenCount: chunk.tokenCount,
		embedding: chunk.role === "parent" ? null : embeddingToBlob(chunk.embedding),
		modelId: chunk.modelId ?? null,
	};
}

function embeddingToBlob(values?: number[]): Buffer | null {
	if (!values) return null;
	return Buffer.from(new Float32Array(values).buffer);
}

function blobToEmbedding(blob: Buffer | null): number[] | undefined {
	if (!blob) return undefined;
	return Array.from(new Float32Array(blob.buffer, blob.byteOffset, Math.floor(blob.byteLength / 4)));
}

interface ImageVlmRow {
	asset_id: string;
	status: ImageVlmJobStatus;
	model_id: string | null;
	source_modified_at: number;
	error: string | null;
	description_json: string | null;
	updated_at: number;
}

function toImageVlm(row: ImageVlmRow): ImageVlmRecord {
	return {
		assetId: row.asset_id,
		status: row.status,
		modelId: row.model_id ?? undefined,
		sourceModifiedAt: row.source_modified_at,
		error: row.error ?? undefined,
		description: row.description_json ? parseMediaDescriptionJson(row.description_json) : undefined,
		updatedAt: row.updated_at,
	};
}

interface VideoVlmRow {
	asset_id: string;
	status: VideoVlmJobStatus;
	model_id: string | null;
	source_modified_at: number;
	error: string | null;
	description_json: string | null;
	updated_at: number;
}

function toVideoVlm(row: VideoVlmRow): VideoVlmRecord {
	return {
		assetId: row.asset_id,
		status: row.status,
		modelId: row.model_id ?? undefined,
		sourceModifiedAt: row.source_modified_at,
		error: row.error ?? undefined,
		description: row.description_json ? parseMediaDescriptionJson(row.description_json) : undefined,
		updatedAt: row.updated_at,
	};
}

interface AudioWriteupRow {
	asset_id: string;
	status: AudioWriteupJobStatus;
	model_id: string | null;
	source_modified_at: number;
	error: string | null;
	description_json: string | null;
	updated_at: number;
}

function toAudioWriteup(row: AudioWriteupRow): AudioWriteupRecord {
	return {
		assetId: row.asset_id,
		status: row.status,
		modelId: row.model_id ?? undefined,
		sourceModifiedAt: row.source_modified_at,
		error: row.error ?? undefined,
		description: row.description_json ? parseMediaDescriptionJson(row.description_json) : undefined,
		updatedAt: row.updated_at,
	};
}

function readyMarkdown(row: { status: string; description_json: string | null } | undefined): string | undefined {
	return row?.status === "ready" && row.description_json ? mediaDescriptionMarkdown(parseMediaDescriptionJson(row.description_json)) : undefined;
}

function deleteUnusedTags(database: Database.Database): void {
	database.prepare(`
		DELETE FROM tags
		WHERE NOT EXISTS (SELECT 1 FROM asset_tags WHERE asset_tags.tag_id = tags.tag_id)
	`).run();
}

function loadSqliteVec(database: Database.Database): { loaded: boolean; note: string } {
	try {
		const sqliteVec = requireSqlite("sqlite-vec") as { getLoadablePath: () => string };
		database.loadExtension(unpackAsarPath(sqliteVec.getLoadablePath()));
		const version = database.prepare("SELECT vec_version()").pluck().get();
		return { loaded: true, note: `sqlite-vec ${String(version)}` };
	} catch (error) {
		const reason = error instanceof Error ? error.message : String(error);
		return { loaded: false, note: `sqlite-vec failed to load: ${reason}` };
	}
}
