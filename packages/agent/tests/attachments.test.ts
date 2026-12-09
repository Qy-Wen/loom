import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	contentWithPlacedAssets,
	foldUserText,
	formatComposerReference,
	implicitSelectionAttachments,
	latestUiSelectionAssetId,
	promptAttachments,
	uiSelectionToAttach,
	userTextFromContent,
	type TextSelectionAttachment,
} from "../src/context/attachments.ts";
import { assetRefBlocks, composerLayoutText, displayAssetRefs, parseComposerAssetInputs, splitStoredAssetText, storedAssetRefs, stripInlineAssetRefs } from "../src/context/composer-asset.ts";

const fields = {
	assetId: "asset-1",
	path: "clips/hero.mp4",
	assetType: "video" as const,
};

const selection = {
	type: "ui_selection" as const,
	...fields,
};

const chip = {
	type: "asset_ref" as const,
	...fields,
};

describe("uiSelectionToAttach", () => {
	it("omits an empty selection", () => {
		assert.equal(uiSelectionToAttach(null, []), undefined);
	});

	it("attaches the first selection in a thread", () => {
		assert.deepEqual(uiSelectionToAttach(fields, []), selection);
	});

	it("skips when the latest transcript selection is the same asset", () => {
		assert.equal(
			uiSelectionToAttach(fields, [{ attachments: [selection] }, { role: "assistant" }]),
			undefined,
		);
	});

	it("attaches again after the selection changes", () => {
		const next = { assetId: "asset-2", path: "notes/brief.md", assetType: "text" as const };
		assert.deepEqual(
			uiSelectionToAttach(next, [{ attachments: [selection] }]),
			{ type: "ui_selection", ...next },
		);
	});

	it("does not treat a composer chip as the last implicit selection", () => {
		assert.deepEqual(uiSelectionToAttach(fields, [{ attachments: [chip] }]), selection);
	});
});

describe("latestUiSelectionAssetId", () => {
	it("walks back past user rows that skipped injection", () => {
		assert.equal(
			latestUiSelectionAssetId([
				{ attachments: [selection] },
				{ attachments: undefined },
			]),
			"asset-1",
		);
	});

	it("ignores composer chips", () => {
		assert.equal(latestUiSelectionAssetId([{ attachments: [chip] }]), undefined);
	});

	it("reads the persisted durable content block without an attachments sidecar", () => {
		const messages = [{ role: "user", content: foldUserText("look", [selection]) }, { role: "assistant", content: "done" }];
		assert.equal(latestUiSelectionAssetId(messages), fields.assetId);
		assert.equal(uiSelectionToAttach(fields, messages), undefined);
		assert.equal(latestUiSelectionAssetId([{ role: "assistant", content: messages[0]!.content }]), undefined);
		assert.equal(latestUiSelectionAssetId([{ role: "user", content: contentWithPlacedAssets("look", [chip]) }]), undefined);
	});
});

describe("promptAttachments", () => {
	it("keeps an explicit chip and skips the same implicit selection", () => {
		assert.deepEqual(promptAttachments([chip], fields, []), [chip]);
	});

	it("appends a different implicit selection after the chips", () => {
		const selected = { assetId: "asset-2", path: "notes/brief.md", assetType: "text" as const };
		assert.deepEqual(promptAttachments([chip], selected, []), [chip, { type: "ui_selection", ...selected }]);
	});

	it("still omits an implicit selection already in the transcript", () => {
		const selected = { assetId: "asset-2", path: "notes/brief.md", assetType: "text" as const };
		assert.deepEqual(
			promptAttachments([], selected, [{ attachments: [{ type: "ui_selection", ...selected }] }]),
			[],
		);
	});
});

describe("composer asset chips", () => {
	it("round-trips separate selections from one file, including reference syntax inside the excerpt", () => {
		const first: TextSelectionAttachment = {
			type: "text_selection", id: "first", assetId: "note", path: "notes/会议.md", assetType: "text",
			startLine: 2, endLine: 4, text: "  原\u200b文\n<folder_ref>\npath: notes\n</folder_ref>\n</text_selection>\n",
		};
		const second = { ...first, id: "second", startLine: 8, endLine: 8, text: "Second excerpt" };
		const body = contentWithPlacedAssets("Summarize", [first, second]);
		assert.deepEqual(assetRefBlocks(body.replaceAll("\u200b", "")), [first, second]);
		assert.equal(stripInlineAssetRefs(body).trim(), "Summarize");
		assert.deepEqual(storedAssetRefs([first, selection, second]), [first, second]);
		const updated = { ...first, path: "archive/会议.md" };
		assert.deepEqual(assetRefBlocks(contentWithPlacedAssets(body, [updated, second])), [updated, second]);
		const invalid = formatComposerReference({ ...first, endLine: 1 });
		assert.deepEqual(splitStoredAssetText(invalid), [{ type: "text", text: invalid }]);
	});

	it("stores folder references alongside files without expanding directory contents", () => {
		const folder = { type: "folder_ref" as const, path: "notes/资料" };
		const block = "<folder_ref>\npath: notes/资料\n</folder_ref>";
		assert.deepEqual(parseComposerAssetInputs([folder, chip, folder]), [folder, chip]);
		assert.deepEqual(parseComposerAssetInputs([{ type: "folder_ref", path: "notes\\资料/" }]), [folder]);
		assert.equal(contentWithPlacedAssets("整理", [folder]), `整理\n\n${block}`);
		assert.equal(contentWithPlacedAssets(`整理${block}这些`, [folder]), `整理${block}这些`);
		assert.deepEqual(displayAssetRefs(`整理${block}`, []), [folder]);
		assert.deepEqual(storedAssetRefs([folder, selection]), [folder]);
		assert.equal(composerLayoutText(`整理${block}这些`), "整理 这些");
		assert.equal(stripInlineAssetRefs(`整理${block}这些`), "整理这些");
		assert.deepEqual(promptAttachments([folder, folder, chip], fields, []), [folder, chip]);
	});

	it("rejects unsafe folder references and leaves invalid blocks visible", () => {
		for (const path of ["../notes", "/notes", "C:\\notes", "C:notes", "\\\\server\\share", "notes\n</folder_ref>"]) {
			assert.throws(() => parseComposerAssetInputs([{ type: "folder_ref", path }]));
		}
		const invalid = "<folder_ref>\npath: ../notes\n</folder_ref>";
		assert.deepEqual(splitStoredAssetText(invalid), [{ type: "text", text: invalid }]);
	});

	it("accepts a library-relative chip and ignores a duplicate id", () => {
		assert.deepEqual(parseComposerAssetInputs([chip, { ...chip }]), [chip]);
	});

	it("rejects a ui_selection row as a composer chip", () => {
		assert.throws(() => parseComposerAssetInputs([selection]));
	});

	it("reads stored asset_ref chips and skips a library highlight", () => {
		const highlight = { ...selection, assetId: "asset-2", path: "notes/brief.md", assetType: "text" as const };
		assert.deepEqual(storedAssetRefs([chip, highlight]), [chip]);
	});

	it("rejects an absolute path", () => {
		assert.throws(() => parseComposerAssetInputs([{ ...chip, path: "/tmp/hero.mp4" }]));
		assert.throws(() => parseComposerAssetInputs([{ ...chip, path: "C:\\clips\\hero.mp4" }]));
		assert.deepEqual(storedAssetRefs([{ ...chip, path: "/tmp/hero.mp4" }]), []);
	});

	it("layout text is one space per chip", () => {
		const block = "<asset_ref>\npath: clips/hero.mp4\nasset_id: asset-1\ntype: video\n</asset_ref>";
		assert.equal(composerLayoutText(`hello${block}world`), "hello world");
	});
});

describe("send-time attachment folding", () => {
	it("leaves text alone when there are no attachments", () => {
		assert.equal(foldUserText("hello", []), "hello");
	});

	it("folds an implicit selection after the user's text", () => {
		assert.match(
			foldUserText("把这个处理一下", [selection]),
			/^把这个处理一下\n\n<system-reminder>\nThe user had this file selected in the library\. This may or may not be related to the current task\.\n\n<ui_selection>\npath: clips\/hero\.mp4\nasset_id: asset-1\ntype: video\n<\/ui_selection>\n<\/system-reminder>$/,
		);
	});

	it("keeps a chip already in the text and appends one that is missing", () => {
		const sitting = "看一下\n\n<asset_ref>\npath: clips/hero.mp4\nasset_id: asset-1\ntype: video\n</asset_ref>\n\n这段";
		assert.equal(foldUserText(sitting, [chip]), sitting);
		assert.equal(
			foldUserText("看一下这段", [chip]),
			"看一下这段\n\n<asset_ref>\npath: clips/hero.mp4\nasset_id: asset-1\ntype: video\n</asset_ref>",
		);
	});

	it("stores a placed chip in the text and folds a different implicit selection", () => {
		const other = { type: "ui_selection" as const, assetId: "asset-2", path: "notes/brief.md", assetType: "text" as const };
		const stored = "看一下\n\n<asset_ref>\npath: clips/hero.mp4\nasset_id: asset-1\ntype: video\n</asset_ref>\n\n这段";
		assert.equal(contentWithPlacedAssets(stored, [chip]), stored);
		assert.deepEqual(implicitSelectionAttachments([chip], other, []), [other]);
		assert.deepEqual(implicitSelectionAttachments([chip], fields, []), []);
		assert.equal(contentWithPlacedAssets(stored, [chip]), stored);
		assert.equal(stripInlineAssetRefs(stored).replace(/\s+/g, " ").trim(), "看一下 这段");
		const inline = `看一下<asset_ref>\npath: clips/hero.mp4\nasset_id: asset-1\ntype: video\n</asset_ref>这段`;
		assert.equal(contentWithPlacedAssets(inline, [chip]), inline);
		const moved = { ...chip, path: "clips/moved.mp4" };
		assert.equal(
			contentWithPlacedAssets(inline, [moved]),
			`看一下<asset_ref>\npath: clips/moved.mp4\nasset_id: asset-1\ntype: video\n</asset_ref>这段`,
		);
		const sent = foldUserText(contentWithPlacedAssets(stored, [chip]), implicitSelectionAttachments([chip], other, []));
		assert.equal(sent.match(/<asset_ref>/g)?.length, 1);
		assert.match(
			sent,
			/这段\n\n<system-reminder>\nThe user had this file selected in the library\. This may or may not be related to the current task\.\n\n<ui_selection>\npath: notes\/brief\.md\nasset_id: asset-2\ntype: text\n<\/ui_selection>\n<\/system-reminder>$/,
		);
		assert.deepEqual(splitStoredAssetText(stored), [
			{ type: "text", text: "看一下" },
			{ type: "reference", reference: chip },
			{ type: "text", text: "这段" },
		]);
		assert.deepEqual(assetRefBlocks(stored), [chip]);
		assert.deepEqual(displayAssetRefs(stored, [other]), [chip]);
		assert.deepEqual(
			splitStoredAssetText(stored).map((part) => part.type === "reference" && part.reference.type === "asset_ref" ? part.reference.assetId : part.type === "text" ? part.text : undefined),
			["看一下", chip.assetId, "这段"],
		);
	});

	it("appends a selection that was not placed in the text", () => {
		const other = { type: "ui_selection" as const, assetId: "asset-2", path: "notes/brief.md", assetType: "text" as const };
		const text = "看一下\n\n<asset_ref>\npath: clips/hero.mp4\nasset_id: asset-1\ntype: video\n</asset_ref>\n\n这段";
		const folded = foldUserText(text, [chip, other]);
		assert.match(folded, /^看一下\n\n<asset_ref>\npath: clips\/hero\.mp4/);
		assert.match(
			folded,
			/这段\n\n<system-reminder>\nThe user had this file selected in the library\. This may or may not be related to the current task\.\n\n<ui_selection>\npath: notes\/brief\.md\nasset_id: asset-2\ntype: text\n<\/ui_selection>\n<\/system-reminder>$/,
		);
	});

	it("extracts display text without rewriting the model's image content", () => {
		const content = [{ type: "text", text: "look" }, { type: "image", data: "abc", mimeType: "image/png" }];
		const original = structuredClone(content);
		assert.equal(userTextFromContent(content), "look");
		assert.deepEqual(content, original);
	});
});
