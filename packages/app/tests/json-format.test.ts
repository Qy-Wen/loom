import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { formatJson, jsonErrorOffset, unescapeJson } from "../src/renderer/workbench/preview/json-format.ts";

describe("json-format", () => {
	it("formats compact JSON with 2-space indentation", () => {
		const result = formatJson('{"enabled":true,"items":[1,{"name":"loom"}]}');
		assert.deepEqual(result, {
			ok: true,
			text: '{\n  "enabled": true,\n  "items": [\n    1,\n    {\n      "name": "loom"\n    }\n  ]\n}',
		});
	});

	it("preserves a single trailing newline when present and stays idempotent", () => {
		const formatted = formatJson('{"a":1}\n\n');
		assert.deepEqual(formatted, { ok: true, text: '{\n  "a": 1\n}\n' });
		assert.deepEqual(formatJson(formatted.text), formatted);
	});

	it("reports syntax errors with an offset for invalid JSON", () => {
		const source = '{\n  "a": 1,\n}';
		const result = formatJson(source);
		assert.equal(result.ok, false);
		assert.ok(result.message.length > 0);
		assert.equal(result.offset, source.indexOf("}"));
	});

	it("points unexpected end of input errors to the end of the document", () => {
		const source = '{"a": [1, 2';
		const result = formatJson(source);
		assert.equal(result.ok, false);
		assert.equal(result.offset, source.length);
	});

	it("parses both position and line/column error formats", () => {
		const source = '{\n  "a": 1,\n  "b": ]';
		assert.equal(jsonErrorOffset("Unexpected token at position 19", source), 19);
		assert.equal(jsonErrorOffset("JSON.parse: unexpected character at line 3 column 8 of the JSON data", source), 19);
		assert.equal(jsonErrorOffset("Unexpected end of JSON input", source), source.length);
		assert.equal(jsonErrorOffset("Some unknown error", source), null);
	});

	it("recursively unescapes embedded JSON objects and arrays while keeping primitive strings intact", () => {
		const source = JSON.stringify({
			graph_input: JSON.stringify({
				actual_model: "gpt-image-2.5-flare",
				height: 1080,
				width: 1920,
				nested: JSON.stringify({ deep: true, items: JSON.stringify([{ id: "001" }]) }),
			}),
			doubleEncoded: JSON.stringify(JSON.stringify({ wrapped: "ok" })),
			keepNumberString: "12345",
			keepBoolString: "true",
			keepQuotedText: '"hello"',
			keepInvalidBrace: "{not json}",
		}, null, 2);

		const result = unescapeJson(source);
		assert.equal(result.ok, true);
		assert.deepEqual(JSON.parse(result.text), {
			graph_input: {
				actual_model: "gpt-image-2.5-flare",
				height: 1080,
				width: 1920,
				nested: { deep: true, items: [{ id: "001" }] },
			},
			doubleEncoded: { wrapped: "ok" },
			keepNumberString: "12345",
			keepBoolString: "true",
			keepQuotedText: '"hello"',
			keepInvalidBrace: "{not json}",
		});
	});

	it("unescapes a root quoted JSON string or raw pasted escaped JSON container", () => {
		const quotedRoot = JSON.stringify('{"actual_model":"gpt-image-2.5-flare","width":1920}');
		assert.deepEqual(unescapeJson(quotedRoot), {
			ok: true,
			text: '{\n  "actual_model": "gpt-image-2.5-flare",\n  "width": 1920\n}',
		});

		const rawRoot = '{\\"actual_model\\":\\"gpt-image-2.5-flare\\",\\"width\\":1920}\n';
		assert.deepEqual(unescapeJson(rawRoot), {
			ok: true,
			text: '{\n  "actual_model": "gpt-image-2.5-flare",\n  "width": 1920\n}\n',
		});
	});

	it("preserves __proto__ keys safely and still reports invalid JSON errors", () => {
		const withProto = '{"__proto__":"{\\"a\\":1}"}';
		const expanded = unescapeJson(withProto);
		assert.deepEqual(expanded, {
			ok: true,
			text: '{\n  "__proto__": {\n    "a": 1\n  }\n}',
		});

		const broken = '{"a": 1,}';
		const failed = unescapeJson(broken);
		assert.equal(failed.ok, false);
		assert.equal(failed.offset, broken.indexOf("}"));
	});
});
