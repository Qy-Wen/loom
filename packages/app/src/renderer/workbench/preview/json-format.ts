export type JsonFormatResult =
	| { ok: true; text: string }
	| { ok: false; message: string; offset: number | null };

const MAX_UNESCAPE_DEPTH = 16;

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

function stringifyJson(value: unknown, source: string): string {
	const formatted = JSON.stringify(value, null, 2);
	return source.endsWith("\n") ? `${formatted}\n` : formatted;
}

function parseEmbeddedContainer(raw: string, depth: number): unknown {
	if (depth >= MAX_UNESCAPE_DEPTH) return undefined;
	const trimmed = raw.trim();
	if (!trimmed) return undefined;
	const first = trimmed[0];
	const last = trimmed[trimmed.length - 1];
	if ((first === "{" && last === "}") || (first === "[" && last === "]")) {
		try {
			const parsed: unknown = JSON.parse(trimmed);
			if (parsed !== null && typeof parsed === "object") {
				return expandJsonStrings(parsed, depth + 1);
			}
		} catch {
			return undefined;
		}
	}
	if (first === '"' && last === '"') {
		try {
			const unwrapped: unknown = JSON.parse(trimmed);
			if (typeof unwrapped === "string") {
				return parseEmbeddedContainer(unwrapped, depth + 1);
			}
		} catch {
			return undefined;
		}
	}
	return undefined;
}

function expandJsonStrings(value: unknown, depth = 0): unknown {
	if (typeof value === "string") {
		const embedded = parseEmbeddedContainer(value, depth);
		return embedded !== undefined ? embedded : value;
	}
	if (Array.isArray(value)) {
		return value.map((item) => expandJsonStrings(item, depth));
	}
	if (value !== null && typeof value === "object") {
		const result = Object.create(null) as Record<string, unknown>;
		for (const [key, entry] of Object.entries(value)) {
			result[key] = expandJsonStrings(entry, depth);
		}
		return result;
	}
	return value;
}

/** Handles a pasted raw escaped JSON container without outer quotes, e.g. `{\"a\":1}`. */
function parseRawEscapedRoot(source: string): unknown {
	const trimmed = source.trim();
	if (!trimmed.includes('\\"')) return undefined;
	const first = trimmed[0];
	const last = trimmed[trimmed.length - 1];
	if (!((first === "{" && last === "}") || (first === "[" && last === "]"))) return undefined;
	try {
		const unescaped: unknown = JSON.parse(`"${trimmed.replace(/\r?\n/g, "\\n")}"`);
		if (typeof unescaped !== "string") return undefined;
		return parseEmbeddedContainer(unescaped, 0);
	} catch {
		return undefined;
	}
}

/**
 * Formats standard JSON with 2-space indentation and line breaks.
 * Keeps a single trailing newline when the input already ends with one.
 */
export function formatJson(source: string): JsonFormatResult {
	try {
		return { ok: true, text: stringifyJson(JSON.parse(source), source) };
	} catch (cause) {
		const message = cause instanceof Error ? cause.message : String(cause);
		return { ok: false, message, offset: jsonErrorOffset(message, source) };
	}
}

/**
 * Recursively parses stringified JSON objects/arrays embedded inside a JSON document
 * (or a root escaped JSON string) and formats the result with 2-space indentation.
 */
export function unescapeJson(source: string): JsonFormatResult {
	try {
		const expanded = expandJsonStrings(JSON.parse(source));
		return { ok: true, text: stringifyJson(expanded, source) };
	} catch (cause) {
		const rawExpanded = parseRawEscapedRoot(source);
		if (rawExpanded !== undefined) {
			return { ok: true, text: stringifyJson(rawExpanded, source) };
		}
		const message = cause instanceof Error ? cause.message : String(cause);
		return { ok: false, message, offset: jsonErrorOffset(message, source) };
	}
}
