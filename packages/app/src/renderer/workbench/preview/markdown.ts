import type { Asset } from "@loom/core";
import MarkdownIt from "markdown-it";
import texmath from "markdown-it-texmath";
import katex from "katex";
import { createAssetLookup, matchWikiLink, resolveLibraryHref, resolveLinkTarget, resolveWikiTarget, type AssetLookup, type WikiLinkMatch } from "@loom/core/references";
import { anchorOf, headingKey } from "./heading-key.ts";
import { fileExtensionLabel, FILE_LINK_CLASS, renderAssetEmbed, renderFileExtension } from "./embed-renderers.ts";
import { KATEX_OPTIONS, MATH_DELIMITERS } from "./math.ts";

export { resolveLibraryHref };
export { headingKey } from "./heading-key.ts";

export type MarkdownReferenceDefinitions = Readonly<Record<string, { href: string; title: string }>>;

export interface MarkdownRenderContext {
	fromRelativePath: string;
	assets: readonly Asset[];
	lazyImages?: boolean;
	compactEmbeds?: boolean;
	interactiveHtml?: boolean;
	/** Built from `assets` when absent. Pass one to share it across renders of the same library. */
	lookup?: AssetLookup;
	references?: MarkdownReferenceDefinitions;
}

/** Marks a reference whose target is not in the library. */
export const BROKEN_REFERENCE_CLASS = "markdown-broken-reference";
/** Carries the asset ID of a link to another library file, for the click handler. */
export const ASSET_LINK_ATTRIBUTE = "data-asset-id";

/** Set on a heading: its text reduced by {@link headingKey}, which a link anchor is matched against. */
export const HEADING_ATTRIBUTE = "data-heading";
/** Set on a link: the heading it points to, reduced by {@link headingKey}. */
export const ANCHOR_ATTRIBUTE = "data-anchor";

function lookupOf(context: MarkdownRenderContext): AssetLookup {
	context.lookup ??= createAssetLookup(context.assets);
	return context.lookup;
}

const markdown = new MarkdownIt({ html: false, breaks: true, linkify: true });
markdown.use(texmath, {
	engine: katex,
	delimiters: MATH_DELIMITERS,
	katexOptions: { ...KATEX_OPTIONS },
});

export function markdownReferenceDefinitions(source: string): MarkdownReferenceDefinitions | undefined {
	if (!source.includes("]:")) return undefined;
	const env: { references?: MarkdownReferenceDefinitions } = {};
	// The block parser collects and validates definitions without rendering any inline links.
	markdown.block.parse(source, markdown, env, []);
	return env.references;
}

export function markdownReference(label: string, definitions: MarkdownReferenceDefinitions | undefined) {
	return definitions?.[markdown.utils.normalizeReference(label)];
}

export function inlineMarkdownDestination(url: string, title: string) {
	const written = url.startsWith("<") ? url.slice(1, -1) : url;
	const href = markdown.utils.unescapeAll(written);
	if (!markdown.validateLink(href)) return undefined;
	return { href, title: markdown.helpers.parseLinkTitle(title, 0, title.length).str };
}

const defaultLinkOpen = markdown.renderer.rules.link_open ?? ((tokens, idx, options, _env, self) => {
	return self.renderToken(tokens, idx, options);
});
markdown.renderer.rules.link_open = (tokens, idx, options, env, self) => {
	const token = tokens[idx];
	const href = String(token.attrGet("href") ?? "");
	const context = env as MarkdownRenderContext | undefined;
	if (token.meta?.wiki) {
		// Already resolved by the wiki_link rule.
	} else if (/^(javascript|data|vbscript):/i.test(href.trim())) {
		token.attrSet("href", "#");
	} else if (context?.fromRelativePath && href.startsWith("#") && href.length > 1) {
		// A heading in this same file.
		const anchor = anchorOf(href.slice(1));
		token.attrSet("href", "#");
		if (anchor) token.attrSet(ANCHOR_ATTRIBUTE, anchor);
	} else if (context?.fromRelativePath && !isPassthroughHref(href)) {
		markInternalLink(token, resolveLinkTarget(context.fromRelativePath, href, lookupOf(context)), href);
	} else {
		token.attrSet("target", "_blank");
		token.attrSet("rel", "noreferrer noopener");
	}
	return defaultLinkOpen(tokens, idx, options, env, self);
};

/** A link to a library file opens that file in the app. A link to a missing one is flagged, not followed. */
function markInternalLink(token: { attrSet(name: string, value: string): void }, target: Asset | undefined | null, written: string): void {
	if (target === null) {
		token.attrSet("target", "_blank");
		token.attrSet("rel", "noreferrer noopener");
		return;
	}
	token.attrSet("href", "#");
	if (!target) {
		token.attrSet("class", BROKEN_REFERENCE_CLASS);
		return;
	}
	token.attrSet(ASSET_LINK_ATTRIBUTE, target.assetId);
	const hash = written.indexOf("#");
	const anchor = hash === -1 ? undefined : anchorOf(written.slice(hash + 1));
	if (anchor) token.attrSet(ANCHOR_ATTRIBUTE, anchor);
}

const defaultHeadingOpen = markdown.renderer.rules.heading_open ?? ((tokens, idx, options, _env, self) => {
	return self.renderToken(tokens, idx, options);
});
type MarkdownToken = ReturnType<typeof markdown.parse>[number];

function headingTokenKey(inline: MarkdownToken | undefined): string {
	const text = (inline?.children ?? [])
		.filter((child) => child.type === "text" || child.type === "code_inline")
		.map((child) => child.content)
		.join("");
	return headingKey(text);
}

markdown.renderer.rules.heading_open = (tokens, idx, options, env, self) => {
	tokens[idx].attrSet(HEADING_ATTRIBUTE, headingTokenKey(tokens[idx + 1]));
	return defaultHeadingOpen(tokens, idx, options, env, self);
};

const defaultFence = markdown.renderer.rules.fence ?? ((tokens, idx, options, _env, self) => {
	return self.renderToken(tokens, idx, options);
});
markdown.renderer.rules.fence = (tokens, idx, options, env, self) => {
	const lang = String(tokens[idx].info ?? "").trim().split(/\s+/)[0]?.toLowerCase();
	if (lang === "mermaid") {
		return `<div class="markdown-mermaid"><pre class="mermaid">${markdown.utils.escapeHtml(tokens[idx].content)}</pre></div>\n`;
	}
	return defaultFence(tokens, idx, options, env, self);
};

const defaultImage = markdown.renderer.rules.image ?? ((tokens, idx, options, _env, self) => {
	return self.renderToken(tokens, idx, options);
});
markdown.renderer.rules.image = (tokens, idx, options, env, self) => {
	const token = tokens[idx];
	const src = String(token.attrGet("src") ?? "");
	const context = env as MarkdownRenderContext | undefined;
	if (context?.lazyImages) token.attrSet("loading", "lazy");
	if (token.meta?.wiki) {
		// Already resolved by the wiki_link rule.
	} else if (src && /^(javascript|vbscript|data):/i.test(src.trim())) {
		token.attrSet("src", "");
	} else if (context && src && !isPassthroughHref(src)) {
		const asset = resolveLinkTarget(context.fromRelativePath, src, lookupOf(context));
		if (asset) {
			const label = self.renderInlineAsText(token.children ?? [], options, env);
			const linked = token.meta?.linkedImage === true;
			// An enclosing link owns navigation and cannot contain an embed's own file link or player controls.
			if (linked && asset.type !== "image") return markdown.utils.escapeHtml(label || asset.filename);
			const hash = src.indexOf("#");
			const html = renderAssetEmbed(asset, {
				target: src, label, alt: label, title: String(token.attrGet("title") ?? ""),
			}, hash === -1 ? undefined : anchorOf(src.slice(hash + 1)), {
				compact: linked || token.meta?.compactImage === true || context.compactEmbeds || asset.relativePath === context.fromRelativePath,
				interactiveHtml: context.interactiveHtml,
			});
			return context.compactEmbeds ? cellEmbed(html) : html;
		}
		if (context.fromRelativePath && asset === undefined) {
			token.attrSet("class", BROKEN_REFERENCE_CLASS);
		}
	}
	return defaultImage(tokens, idx, options, env, self);
};

export function isPassthroughHref(href: string): boolean {
	return /^(https?:|loom-asset:|mailto:|blob:|#)/i.test(href.trim());
}

function cellEmbed(html: string, sourceFrom?: number): string {
	const offset = sourceFrom === undefined ? "" : ` data-source-from="${sourceFrom}"`;
	return `<span class="markdown-cell-embed"${offset} contenteditable="false">${html}</span>`;
}

/**
 * `[[target]]` and `![[target]]` as an inline rule, so code spans, code blocks and escaped text are left alone.
 * Both the editor and HTML preview use the same file embed renderers.
 */
interface WikiEmbedToken {
	asset: Asset;
	reference: WikiLinkMatch;
	anchor?: string;
	compact?: boolean;
}

markdown.renderer.rules.wiki_embed = (tokens, idx, _options, env) => {
	const context = env as MarkdownRenderContext | undefined;
	const { asset, reference, anchor, compact } = tokens[idx].meta?.embed as WikiEmbedToken;
	const html = renderAssetEmbed(asset, reference, anchor, {
		compact: compact || context?.compactEmbeds,
		interactiveHtml: context?.interactiveHtml,
	});
	return context?.compactEmbeds ? cellEmbed(html, reference.from) : html;
};
markdown.renderer.rules.wiki_file_extension = (tokens, idx) => renderFileExtension(tokens[idx].content);

markdown.core.ruler.after("inline", "embed_layout", ({ tokens }) => {
	for (const [index, token] of tokens.entries()) {
		const previous = tokens[index - 1]?.type;
		const compact = previous === "td_open" || previous === "th_open";
		let linked = false;
		for (const child of token.children ?? []) {
			if (child.type === "link_open") linked = true;
			else if (child.type === "link_close") linked = false;
			else if (compact && child.type === "wiki_embed" && child.meta) (child.meta.embed as WikiEmbedToken).compact = true;
			else if (child.type === "image") child.meta = { ...child.meta, compactImage: compact, linkedImage: linked };
		}
	}
});
markdown.inline.ruler.before("link", "wiki_link", (state, silent) => {
	const { src, pos } = state;
	const found = matchWikiLink(src, pos);
	if (!found) return false;
	if (silent) return true;

	const { embed, target: written, label } = found;
	const close = found.end - 2;
	const context = state.env as unknown as MarkdownRenderContext | undefined;
	const hash = written.indexOf("#");
	const anchor = hash === -1 ? undefined : anchorOf(written.slice(hash + 1));
	// Without a library (a loose snippet) nothing can be resolved, so nothing is flagged either.
	const asset = context?.assets ? resolveWikiTarget(written, lookupOf(context)) : null;
	if (context?.assets && anchor && hash === 0) {
		// `[[#Heading]]`: a heading in this same file.
		const link = state.push("link_open", "a", 1);
		link.attrs = [["href", "#"], [ANCHOR_ATTRIBUTE, anchor]];
		link.attrSet("class", FILE_LINK_CLASS);
		link.meta = { wiki: true };
		state.push("text", "", 0).content = label || written.slice(hash + 1).split("#").pop() || written;
		state.push("link_close", "a", -1);
		state.pos = close + 2;
		return true;
	}
	if (asset === null) {
		const text = state.push("text", "", 0);
		text.content = src.slice(pos, close + 2);
		state.pos = close + 2;
		return true;
	}
	if (embed && asset?.relativePath !== context?.fromRelativePath) {
		if (asset) {
			const token = state.push("wiki_embed", "", 0);
			token.meta = { embed: { asset, reference: found, anchor } satisfies WikiEmbedToken };
		} else {
			state.push("span_open", "span", 1).attrSet("class", BROKEN_REFERENCE_CLASS);
			state.push("text", "", 0).content = src.slice(pos, found.end);
			state.push("span_close", "span", -1);
		}
	} else {
		const link = state.push("link_open", "a", 1);
		link.attrs = [["href", "#"]];
		link.attrSet("class", asset ? FILE_LINK_CLASS : BROKEN_REFERENCE_CLASS);
		if (asset) link.attrSet(ASSET_LINK_ATTRIBUTE, asset.assetId);
		if (asset && anchor) link.attrSet(ANCHOR_ATTRIBUTE, anchor);
		link.meta = { wiki: true };
		state.push("text", "", 0).content = label || written.replaceAll("#", " > ");
		const extension = asset && fileExtensionLabel(asset, found);
		if (extension) state.push("wiki_file_extension", "", 0).content = extension;
		state.push("link_close", "a", -1);
	}
	state.pos = close + 2;
	return true;
});

export function renderMarkdown(source: string, context?: MarkdownRenderContext, heading?: string): string {
	// Definitions belong to the document being rendered. The library lookup can be shared across documents.
	const env = context ? { ...context, lookup: lookupOf(context), references: undefined } : {};
	if (!heading) return markdown.render(source, env);
	const tokens = markdown.parse(source, env);
	const isHeading = (token: MarkdownToken) => token.type === "heading_open" && token.level === 0;
	const start = tokens.findIndex((token, index) => isHeading(token) && headingTokenKey(tokens[index + 1]) === heading);
	if (start === -1) return "";
	const end = tokens.findIndex((token, index) => index > start && isHeading(token) && token.tag <= tokens[start].tag);
	return markdown.renderer.render(tokens.slice(start, end === -1 ? undefined : end), markdown.options, env);
}

function headingTokenLabel(inline: MarkdownToken | undefined): string {
	return (inline?.children ?? []).map((child) => {
		if (/^(text|code_inline|image|math_inline|math_inline_double)$/.test(child.type)) return child.content;
		return child.type === "softbreak" || child.type === "hardbreak" ? " " : "";
	}).join("").trim();
}

export function markdownHeadingText(source: string): { key: string; label: string } {
	const inline = markdown.parseInline(source, {})[0];
	return { key: headingTokenKey(inline), label: headingTokenLabel(inline) };
}

export interface MarkdownHeading {
	line: number;
	level: number;
	label: string;
}

/** The body headings, with original line numbers so duplicate labels have distinct destinations. */
export function markdownHeadings(source: string): MarkdownHeading[] {
	const body = source.replace(/^\uFEFF?---[ \t]*\r?\n(?:[\s\S]*?\n)??---[ \t]*(?:\r?\n|$)/, (block) => block.replace(/[^\n]/g, ""));
	const tokens = markdown.parse(body, { fromRelativePath: "", assets: [] });
	return tokens.flatMap((token, index) => {
		if (token.type !== "heading_open" || !token.map) return [];
		return [{ line: token.map[0] + 1, level: Number(token.tag[1]), label: headingTokenLabel(tokens[index + 1]) }];
	});
}

/** One line of Markdown without the paragraph around it: the content of a table cell. */
export function renderInlineMarkdown(source: string, context?: MarkdownRenderContext): string {
	return markdown.renderInline(source, context ? { ...context, compactEmbeds: true } : {});
}
