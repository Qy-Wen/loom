import { COMPOSER_IMAGE_MAX_BYTES, COMPOSER_IMAGE_MAX_COUNT, parseComposerImageInputs, sniffComposerImage, type ComposerImageInput } from "@loom/agent/composer-image";

import type { Messages } from "../../shared/locale.ts";

export type StoredMessageImage = { filename: string; url: string };
export type DraftComposerImage = { id: string } & (ComposerImageInput | StoredMessageImage);

async function imageInput(blob: Blob, filename: string): Promise<ComposerImageInput> {
	if (blob.size > COMPOSER_IMAGE_MAX_BYTES) throw new Error("Each image must be 8 MB or smaller.");
	const bytes = new Uint8Array(await blob.arrayBuffer());
	const mimeType = sniffComposerImage(bytes);
	if (!mimeType) throw new Error("Use a JPEG, PNG, GIF, or WebP image.");
	const chunks: string[] = [];
	for (let offset = 0; offset < bytes.length; offset += 8192) chunks.push(String.fromCharCode(...bytes.subarray(offset, offset + 8192)));
	return { filename, mimeType, data: btoa(chunks.join("")) };
}

/** Disk files use paths. Pasted screenshots supply bytes because Electron gives them no path. */
export async function composerFileInputs(
	files: readonly File[],
	pathForFile: (file: File) => string,
): Promise<{ paths: string[]; images: ComposerImageInput[] }> {
	const paths: string[] = [];
	const images: ComposerImageInput[] = [];
	for (const file of files) {
		let path = "";
		try { path = pathForFile(file); } catch { /* Clipboard files may have no native path. */ }
		if (path) {
			paths.push(path);
			continue;
		}
		if (images.length >= COMPOSER_IMAGE_MAX_COUNT) throw new Error("Attach up to 4 images.");
		images.push(await imageInput(file, file.name));
	}
	return { paths, images: parseComposerImageInputs(images) };
}

export function asDraftImage(image: ComposerImageInput | StoredMessageImage): DraftComposerImage {
	return { ...image, id: crypto.randomUUID() };
}

export async function draftImageInputs(images: readonly DraftComposerImage[]): Promise<ComposerImageInput[]> {
	return Promise.all(images.map(async (image) => {
		if (!("url" in image)) return image;
		const response = await fetch(image.url);
		if (!response.ok) throw new Error("Could not read the message image.");
		return imageInput(await response.blob(), image.filename);
	}));
}

export function composerAttachmentError(cause: unknown, labels: Messages["chat"]): string {
	if (!(cause instanceof Error)) return labels.attachFailed;
	const detail = cause.message;
	if (detail.endsWith("Attach up to 4 images.")) return labels.imageCountLimit(COMPOSER_IMAGE_MAX_COUNT);
	if (detail.endsWith("Each image must be 8 MB or smaller.")) return labels.imageSizeLimit;
	if (detail.endsWith("JPEG, PNG, GIF, or WebP image.")) return labels.imageFormats;
	if (detail.endsWith("Image data is invalid.")) return labels.attachFailed;
	return detail;
}
