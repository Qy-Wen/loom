import { editorExtensionMatches, type EditorExtension } from "../../../shared/editor-extension.ts";
import { isMarkdownFile } from "../../../shared/markdown-file.ts";
import { isHtmlFile, isPlainTextFile } from "../../../shared/text-file.ts";

export type DocumentView =
	| { id: "markdown" | "html" | "text"; kind: "builtin" }
	| { id: string; kind: "extension"; extension: EditorExtension };

export function resolveDocumentViews(filename: string, extensions: readonly EditorExtension[], preference?: string): {
	views: DocumentView[];
	active: DocumentView | undefined;
} {
	const native = isMarkdownFile(filename) ? "markdown" : isHtmlFile(filename) ? "html" : isPlainTextFile(filename) ? "text" : undefined;
	const views: DocumentView[] = extensions.filter((extension) => editorExtensionMatches(extension, filename))
		.map((extension) => ({ id: extension.id, kind: "extension", extension }));
	if (native) views.unshift({ id: native, kind: "builtin" });
	const preferred = views.find((view) => view.id === preference);
	return { views, active: preferred ?? (native || views.length === 1 ? views[0] : undefined) };
}
