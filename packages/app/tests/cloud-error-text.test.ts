import assert from "node:assert/strict";
import { test } from "node:test";
import { libraryFolderBusyError } from "../src/shared/cloud-backup.ts";
import { cloudErrorMessage } from "../src/shared/cloud-error-text.ts";

test("cloud errors follow the interface language", () => {
	const folder = libraryFolderBusyError("D:\\notes");
	assert.match(cloudErrorMessage("en", folder), /File Explorer/);
	assert.match(cloudErrorMessage("zh-CN", folder), /资源管理器/);
	assert.equal(cloudErrorMessage("en", "Configure cloud storage first"), "Configure cloud storage first");
	assert.equal(cloudErrorMessage("zh-CN", "Configure cloud storage first"), "请先配置云存储。");
	assert.equal(cloudErrorMessage("zh-CN", "Cloud file checksum mismatch: a.md"), "云端文件校验和不匹配：a.md");
	assert.equal(cloudErrorMessage("zh-CN", "COS GetBucket: AccessDenied (HTTP 403)"), "COS GetBucket：AccessDenied（HTTP 403）");
	assert.equal(cloudErrorMessage("zh-CN", "The cloud library changed during pull. Check again.; local backup status could not be saved"), "拉取过程中云端素材库发生了变化，请重新检查，本地备份状态未能保存。");
	assert.equal(cloudErrorMessage("zh-CN", "Some provider detail"), "Some provider detail");
});
