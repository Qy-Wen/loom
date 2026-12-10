import type { Text } from "@codemirror/state";
import type { MarkdownDefaultFoldLevel } from "../../../shared/markdown-file.ts";
import type { MarkdownMode } from "./codemirror-markdown.ts";
import type { EditorLocation } from "./editor-location.ts";

export interface TextTabPosition {
	kind: "text";
	editing: boolean;
	preview?: { top: number; left: number };
	editor?: EditorLocation;
}

export type DocumentTabPosition =
	| TextTabPosition
	| {
		kind: "markdown";
		mode: MarkdownMode;
		location: EditorLocation;
		folds?: { doc: Text; level: MarkdownDefaultFoldLevel; ranges: { from: number; to: number }[] };
	};

export type DocumentTabPositions = Map<string, DocumentTabPosition>;
