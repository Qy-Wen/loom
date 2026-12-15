import type { Asset } from "@loom/core";
import { isCanvasFile } from "../../../shared/canvas.ts";
import { isMarkdownFile } from "../../../shared/markdown-file.ts";
import { markdownEmbedLayout } from "../../../shared/markdown-reference.ts";
import { isHtmlFile, TEXT_FILE_EDIT_LIMIT_BYTES } from "../../../shared/text-file.ts";
import { assetPosterUrl, assetPreviewUrl, extensionOf } from "../../assets/asset-utils.ts";

export interface AssetEmbedReference {
	target: string;
	label: string;
	alt?: string;
	title?: string;
	imageLink?: { assetId?: string; anchor?: string; href?: string };
}

interface EmbedContent {
	asset: Asset;
	label: string;
	alt: string;
	title: string;
	imageLink: string;
	extension: string;
	href: string;
	src: string;
	compact: boolean;
	interactiveHtml: boolean;
}

export const EMBED_LINK_SELECTOR = "a[data-embed-link]";
export const EMBED_IMAGE_SELECTOR = "img[data-embed-image-id]";
export const EMBED_IMAGE_LINK_SELECTOR = "a[data-embed-image-link]";
export const NOTE_EMBED_SELECTOR = ".markdown-note-embed[data-note-asset-id]";
export const CANVAS_EMBED_SELECTOR = ".markdown-canvas-embed[data-canvas-asset-id]";
export const FILE_LINK_CLASS = "markdown-file-link";
export const FILE_EXTENSION_CLASS = "markdown-file-link-extension";

function escapeHtml(value: string): string {
	return value.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

export function fileExtensionLabel(asset: Asset, { target, label }: AssetEmbedReference): string {
	if (label) return "";
	const extension = extensionOf(asset.filename);
	return extensionOf(target || asset.filename) === extension ? "" : extension.slice(1);
}

export function renderFileExtension(extension: string): string {
	return extension ? `<small class="${FILE_EXTENSION_CLASS}">${escapeHtml(extension)}</small>` : "";
}

function fileCard({ href, label, title, extension }: EmbedContent): string {
	return `<a class="markdown-embed-file ${FILE_LINK_CLASS}" ${href}${title}><span>${label}</span>${renderFileExtension(extension)}</a>`;
}

function mediaBlock(embed: EmbedContent, preview: string): string {
	return `<span class="markdown-embed-media">${preview}${fileCard(embed)}</span>`;
}

function imagePreview(embed: EmbedContent): string {
	const { asset, src, alt, title, imageLink, compact } = embed;
	const focusable = imageLink ? "" : ' tabindex="0"';
	const image = `<img class="cm-live-image markdown-embed-image" data-embed-image-id="${escapeHtml(asset.assetId)}" src="${src}" alt="${alt}" loading="lazy" draggable="false"${focusable}${title}>`;
	return compact ? image : mediaBlock(embed, imageLink ? `<a data-embed-image-link${imageLink}>${image}</a>` : image);
}

function videoPreview(embed: EmbedContent): string {
	const poster = escapeHtml(assetPosterUrl(embed.asset));
	// The poster image sizes the player even after the browser switches to video frames.
	const sizingImage = `<img src="${poster}" alt="" aria-hidden="true" loading="lazy" width="640" height="360">`;
	const player = `<video src="${embed.src}" poster="${poster}" aria-label="${embed.label}" controls playsinline preload="none" loading="lazy"></video>`;
	return mediaBlock(embed, `<span class="markdown-embed-video">${sizingImage}${player}</span>`);
}

function htmlPreview(embed: EmbedContent): string {
	if (embed.interactiveHtml && embed.asset.size <= TEXT_FILE_EDIT_LIMIT_BYTES) {
		return mediaBlock(embed, `<span class="markdown-embed-html" data-html-preview-src="${embed.src}" data-html-preview-title="${embed.label}"></span>`);
	}
	return mediaBlock(embed, `<iframe class="markdown-embed-html" src="${embed.src}" title="${embed.label}" sandbox="" loading="lazy" referrerpolicy="no-referrer"></iframe>`);
}

const renderers: Partial<Record<Asset["type"], (content: EmbedContent) => string>> = {
	image: imagePreview,
	video: videoPreview,
	audio: (embed) => mediaBlock(embed, `<audio src="${embed.src}" aria-label="${embed.label}" controls preload="none" loading="lazy"></audio>`),
};

/** Shared by the editor and rendered Markdown. Table cells use compact embeds. */
export function renderAssetEmbed(asset: Asset, reference: AssetEmbedReference, anchor: string | undefined, {
	compact = false, interactiveHtml = false,
}: { compact?: boolean; interactiveHtml?: boolean } = {}): string {
	const htmlFile = isHtmlFile(asset.relativePath);
	const canvasFile = isCanvasFile(asset.relativePath);
	const renderer = compact && (htmlFile || canvasFile || markdownEmbedLayout(asset.type) === "block")
		? fileCard : htmlFile ? htmlPreview : renderers[asset.type] ?? fileCard;
	const fragment = anchor ? ` data-anchor="${escapeHtml(anchor)}"` : "";
	const imageLinkAttributes = [
		["data-asset-id", reference.imageLink?.assetId],
		["data-anchor", reference.imageLink?.anchor],
	].map(([name, value]) => value ? ` ${name}="${escapeHtml(value)}"` : "").join("");
	const imageLink = imageLinkAttributes || reference.imageLink?.href
		? ` href="${escapeHtml(reference.imageLink?.href || "#")}"${imageLinkAttributes}` : "";
	const label = reference.label || reference.target || asset.filename;
	const html = renderer({
		asset,
		label: escapeHtml(label),
		alt: escapeHtml(reference.alt ?? label),
		title: reference.title ? ` title="${escapeHtml(reference.title)}"` : "",
		imageLink,
		extension: fileExtensionLabel(asset, reference),
		href: `href="#" data-embed-link data-asset-id="${escapeHtml(asset.assetId)}"${fragment}`,
		src: escapeHtml(assetPreviewUrl(asset)),
		compact,
		interactiveHtml,
	});
	if (compact) return html;
	if (canvasFile) {
		return `<span class="markdown-canvas-embed" data-canvas-asset-id="${escapeHtml(asset.assetId)}"><span class="markdown-canvas-embed-content"></span>${html}</span>`;
	}
	if (!isMarkdownFile(asset.relativePath) || (!anchor && reference.target.includes("#"))) return html;
	return `<span class="markdown-note-embed" data-note-asset-id="${escapeHtml(asset.assetId)}"><span class="markdown-note-embed-content markdown-preview-body thin-scroll"></span>${html}</span>`;
}
