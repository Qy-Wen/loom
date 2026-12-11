import assert from "node:assert/strict";
import { test } from "node:test";
import {
	collectExpandedFolders,
	parseExpandedFolders,
	removeFolderFromSet,
	restoreCollapsedFolders,
} from "../src/renderer/library/use-expanded-folders.ts";

test("parseExpandedFolders deduplicates strings and ignores invalid stored values", () => {
	assert.deepEqual(parseExpandedFolders(null), []);
	assert.deepEqual(parseExpandedFolders({}), []);
	assert.deepEqual(parseExpandedFolders(["a", "", 42, "a/b", "a", null]), ["a", "a/b"]);
});

test("restoreCollapsedFolders reopens saved folders and keeps unseen folders collapsed", () => {
	const folders = ["a", "a/b", "a/new", "c", "fresh"];
	const collapsed = restoreCollapsedFolders(folders, ["a", "a/b", "deleted"]);
	assert.deepEqual([...collapsed].sort(), ["a/new", "c", "fresh"]);
	assert.deepEqual(collectExpandedFolders(folders, collapsed), ["a", "a/b"]);
});

test("restoreCollapsedFolders collapses every folder when nothing was saved", () => {
	const folders = ["a", "b/c"];
	assert.deepEqual([...restoreCollapsedFolders(folders, [])].sort(), ["a", "b/c"]);
});

test("removeFolderFromSet removes the folder and its descendants and keeps reference on no-op", () => {
	const collapsed = new Set(["a", "a/child", "a/child/deep", "ab", "b"]);
	assert.equal(removeFolderFromSet(collapsed, "missing"), collapsed);
	assert.deepEqual([...removeFolderFromSet(collapsed, "a")].sort(), ["ab", "b"]);
});
