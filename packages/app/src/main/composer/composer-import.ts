import { isAbsolute, relative, sep } from "node:path";
import { COMPOSER_IMAGE_MAX_COUNT, isComposerImagePath } from "@loom/agent";
import type { ComposerFileAttachments, UiSelectionDraft } from "../../shared/ipc.ts";
import { readComposerImage } from "./composer-images.ts";

export function composerFilePaths(value: unknown): string[] {
	if (!Array.isArray(value) || value.some((path) => typeof path !== "string")) {
		throw new Error("Composer files must be a list of paths");
	}
	return value;
}

export async function attachComposerFiles(
	root: string,
	paths: string[],
	importFiles: (paths: string[]) => Promise<UiSelectionDraft[]>,
): Promise<ComposerFileAttachments> {
	const imagePaths: string[] = [];
	const libraryPaths: string[] = [];
	for (const path of new Set(paths)) {
		const fromRoot = relative(root, path);
		const outsideLibrary = fromRoot === ".." || fromRoot.startsWith(`..${sep}`) || isAbsolute(fromRoot);
		if (outsideLibrary && isComposerImagePath(path)) imagePaths.push(path);
		else libraryPaths.push(path);
	}
	if (imagePaths.length > COMPOSER_IMAGE_MAX_COUNT) throw new Error("Attach up to 4 images.");
	const images = await Promise.all(imagePaths.map(readComposerImage));
	const assets = libraryPaths.length ? await importFiles(libraryPaths) : [];
	return { assets, images };
}
