import type { SourceLineRange } from "@loom/core";

const assetPrefix = "#loom-asset:";

/** Shared wording for agents whose tool results carry ready-to-copy library links. */
export const ASSET_REFERENCE_REPLY_INSTRUCTIONS =
	"When mentioning a library file in your reply, copy its referenceLink from the tool result as an inline Markdown link. " +
	"When citing a passage, prefer the referenceLink with its line range from deep_search_assets or read_asset. To cite a narrower range, use read_asset with the offset and limit for those lines. Do not invent a line range. " +
	"Use the same link verbatim when it comes from a retrieval agent. Put it in the prose outside code spans and fences. " +
	"If you only know a library-relative path, use the relativePath argument of search_assets for an exact lookup when available. " +
	"If no link can be resolved, give the library-relative path as plain text. Do not invent paths or ids.";

export function withAssetReferenceLink<T extends { assetId: string; relativePath: string }>(asset: T, lines?: SourceLineRange): T & { referenceLink: string } {
	const label = asset.relativePath
		.replace(/[\r\n]+/g, " ")
		.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
		.replace(/[\\[\]*_`~]/g, "\\$&");
	const id = encodeURIComponent(asset.assetId).replaceAll("(", "%28").replaceAll(")", "%29");
	const range = lines ? `?lines=${lines.startLine}-${lines.endLine}` : "";
	return { ...asset, referenceLink: `[${label}](${assetPrefix}${id}${range})` };
}

export function parseAssetReferenceHref(href: string | undefined): { assetId: string; lines?: SourceLineRange } | undefined {
	if (!href?.startsWith(assetPrefix)) return;
	const [encodedId, query] = href.slice(assetPrefix.length).split("?", 2);
	let assetId: string;
	try { assetId = decodeURIComponent(encodedId ?? ""); }
	catch { return; }
	if (!assetId) return;
	const range = /^lines=([1-9]\d*)-([1-9]\d*)$/.exec(query ?? "");
	if (!range) return { assetId };
	const startLine = Number(range[1]);
	const endLine = Number(range[2]);
	if (!Number.isSafeInteger(startLine) || !Number.isSafeInteger(endLine) || endLine < startLine) return { assetId };
	return { assetId, lines: { startLine, endLine } };
}
