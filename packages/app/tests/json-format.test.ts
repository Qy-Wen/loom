import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { formatJson, jsonErrorOffset } from "../src/renderer/workbench/preview/json-format.ts";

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
});
