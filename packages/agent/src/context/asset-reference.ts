/** Shared wording for agents whose tool results carry ready-to-copy library links. */
export const ASSET_REFERENCE_REPLY_INSTRUCTIONS =
	"When mentioning a library file in your reply, copy its referenceLink from the tool result as an inline Markdown link. " +
	"Use the same link verbatim when it comes from a retrieval agent. Put it in the prose outside code spans and fences. " +
	"If you only know a library-relative path, use the relativePath argument of search_assets for an exact lookup when available. " +
	"If no link can be resolved, give the library-relative path as plain text. Do not invent paths or ids.";

export function withAssetReferenceLink<T extends { assetId: string; relativePath: string }>(asset: T): T & { referenceLink: string } {
	const label = asset.relativePath
		.replace(/[\r\n]+/g, " ")
		.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
		.replace(/[\\[\]*_`~]/g, "\\$&");
	const id = encodeURIComponent(asset.assetId).replaceAll("(", "%28").replaceAll(")", "%29");
	return { ...asset, referenceLink: `[${label}](#loom-asset:${id})` };
}
