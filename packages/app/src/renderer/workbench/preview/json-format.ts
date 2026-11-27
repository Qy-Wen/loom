export type JsonFormatResult =
	| { ok: true; text: string }
	| { ok: false; message: string; offset: number | null };

function offsetAtLineColumn(source: string, line: number, column: number): number {
	if (line < 1 || column < 1) return 0;
	let currentLine = 1;
	let index = 0;
	while (currentLine < line && index < source.length) {
		const nextBreak = source.indexOf("\n", index);
		if (nextBreak < 0) return source.length;
		index = nextBreak + 1;
		currentLine += 1;
	}
	return Math.min(index + column - 1, source.length);
}

/** Extracts a 0-based character offset in `source` from a `JSON.parse` error message when available. */
export function jsonErrorOffset(message: string, source: string): number | null {
	const position = /\bat position (\d+)\b/i.exec(message);
	if (position) return Math.min(Number(position[1]), source.length);

	const lineColumn = /\bline (\d+) column (\d+)\b/i.exec(message);
	if (lineColumn) return offsetAtLineColumn(source, Number(lineColumn[1]), Number(lineColumn[2]));

	if (/unexpected end of json input/i.test(message)) return source.length;
	return null;
}

/**
 * Formats standard JSON with 2-space indentation and line breaks.
 * Keeps a single trailing newline when the input already ends with one.
 */
export function formatJson(source: string): JsonFormatResult {
	try {
		const formatted = JSON.stringify(JSON.parse(source), null, 2);
		return { ok: true, text: source.endsWith("\n") ? `${formatted}\n` : formatted };
	} catch (cause) {
		const message = cause instanceof Error ? cause.message : String(cause);
		return { ok: false, message, offset: jsonErrorOffset(message, source) };
	}
}
