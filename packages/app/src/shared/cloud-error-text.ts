import type { AppLanguage } from "./general-settings.ts";
import { libraryFolderBusyPath } from "./cloud-backup.ts";
import { messagesFor } from "./locale.ts";

/** English messages thrown by cloud backup and shown on the cloud settings page. */
const zh: Record<string, string> = {
	"Invalid pending cloud update; recovery files were retained": "未完成的云端更新无效，恢复文件已保留。",
	"Cloud recovery files are missing": "云端恢复文件缺失。",
	"Original library recovery files are missing": "原素材库的恢复文件缺失。",
	"Cloud recovery directory cannot be a link": "云端恢复目录不能是链接。",
	"Updated library is missing; recovery files were retained": "更新后的素材库缺失，恢复文件已保留。",
	"Cloud recovery library cannot be a link": "云端恢复的素材库不能是链接。",
	"Cloud recovery library identity mismatch": "云端恢复的素材库身份不匹配。",
	"Library path changed; cloud recovery files were retained": "素材库路径已变化，云端恢复文件已保留。",
	"Original library is missing; recovery files were retained": "原素材库缺失，恢复文件已保留。",
	"The cloud library changed during pull. Check again.": "拉取过程中云端素材库发生了变化，请重新检查。",
	"Recover the pending cloud update before trying again": "请先恢复尚未完成的云端更新，然后再试。",
	"Local files changed after the pull preview. Cancel and check again.": "预览之后本地文件发生了变化。请取消并重新检查。",
	"Cloud library identity mismatch": "云端素材库身份不匹配。",
	"Local files changed during pull. Check again.": "拉取过程中本地文件发生了变化，请重新检查。",
	"Invalid sync baseline": "同步基准无效。",
	"Invalid sync baseline entry": "同步基准条目无效。",
	"Invalid sync library ID": "同步素材库 ID 无效。",
	"Sync baseline library mismatch": "同步基准与素材库不匹配。",
	"This library has no cloud copy. Restore a cloud library first, then update that same library.": "此素材库没有云端副本。请先恢复一个云端素材库，再更新同一个库。",
	"The cloud copy is incomplete. Finish its update on the source computer first.": "云端副本不完整。请先在来源电脑上完成更新。",
	"The cloud library identity is missing or invalid": "云端素材库身份缺失或无效。",
	"Choose how to resolve each conflict": "请为每项冲突选择处理方式。",
	"Invalid conflict choice": "冲突选择无效。",
	"Choose how to resolve every conflict": "请处理全部冲突。",
	"Invalid cloud library ID": "云端素材库 ID 无效。",
	"Invalid cloud library metadata": "云端素材库元数据无效。",
	"Cloud metadata is too large": "云端元数据过大。",
	"Cloud library ID does not match its key": "云端素材库 ID 与其键不匹配。",
	"Invalid cloud library manifest": "云端素材库清单无效。",
	"Duplicate or case-conflicting paths in cloud library": "云端素材库中存在重复或大小写冲突的路径。",
	"Invalid cloud file entry": "云端文件条目无效。",
	"Missing parent directory in cloud library": "云端素材库缺少父文件夹。",
	"Cloud library size does not match metadata": "云端素材库大小与元数据不一致。",
	"Cloud manifest checksum mismatch": "云端清单校验和不匹配。",
	"Cloud manifest is too large": "云端清单过大。",
	"The cloud library changed on another device. Refresh and retry.": "云端素材库已在另一台设备上更改。请刷新后重试。",
	"Backup concurrency must be between 1 and 4": "备份并发数必须在 1 到 4 之间。",
	"Refusing to delete outside the current cloud library": "拒绝删除当前云端素材库以外的内容。",
	"The cloud library changed during preview. Refresh and retry.": "预览过程中云端素材库发生了变化。请刷新后重试。",
	"Cloud library metadata key does not match its content": "云端素材库元数据键与内容不匹配。",
	"Refusing to delete outside the selected cloud library": "拒绝删除所选云端素材库以外的内容。",
	"Cloud library still contains files. Refresh and retry.": "云端素材库中仍有文件。请刷新后重试。",
	"Cloud copy is incomplete. Update it from the source library before restoring.": "云端副本不完整。请先在来源素材库完成更新，再恢复。",
	"Unsafe library name in backup": "备份中的素材库名称不安全。",
	"Invalid local cloud backup cache": "本地云备份缓存无效。",
	"Invalid cached backup identity": "缓存的备份身份无效。",
	"Invalid cached backup time": "缓存的备份时间无效。",
	"Invalid cached backup error": "缓存的备份错误无效。",
	"Invalid cached backup operation": "缓存的备份操作无效。",
	"Invalid cached backup files": "缓存的备份文件无效。",
	"Library contains a link; preview before backing up": "素材库中含有链接，请先预览再备份。",
	"Invalid library backup identity": "素材库备份身份无效。",
	"Cannot check local library": "无法检查本地素材库。",
	"Invalid encrypted cloud credentials": "加密的云存储凭证无效。",
	"Configure cloud storage first": "请先配置云存储。",
	"Cloud storage is disabled. Choose a storage provider first.": "云存储未启用。请先选择云服务厂商。",
	"Cannot decrypt cloud credentials on this computer. Enter them again.": "无法在这台电脑上解密云存储凭证。请重新输入。",
	"System credential encryption is unavailable": "系统凭证加密不可用。",
	"Enter credentials for the selected cloud provider": "请输入所选云服务厂商的凭证。",
	"Enter the full COS bucket name, including APPID": "请输入完整的 COS 存储桶名称，包括 APPID。",
	"Invalid COS region": "COS 地域无效。",
	"Invalid COS credentials": "COS 凭证无效。",
	"Enter both SecretId and SecretKey": "请同时输入 SecretId 和 SecretKey。",
	"Enter SecretId and SecretKey": "请输入 SecretId 和 SecretKey。",
	"Invalid cloud configuration": "云存储配置无效。",
	"Unsupported cloud provider": "不支持的云服务厂商。",
	"Cloud credentials do not match the selected provider": "云存储凭证与所选厂商不匹配。",
	"Cloud backup is closing": "云备份正在关闭。",
	"A cloud operation is already running": "已有云端操作正在进行。",
	"Refresh cloud libraries and choose a completed copy before restoring": "请刷新云端素材库，并选择一份已完成的副本再恢复。",
	"Refresh cloud libraries and choose a copy before deleting": "请刷新云端素材库，并选择一份副本再删除。",
	"Updating the current library is unavailable": "无法更新当前素材库。",
	"This pull preview is no longer active": "这次拉取预览已失效。",
	"Restore a backup first": "请先恢复一份备份。",
	"Cloud connection test object is missing": "云连接测试对象缺失。",
	"Cloud connection test content mismatch": "云连接测试内容不一致。",
	"Cloud operation failed": "云端操作失败。",
	"Cloud operation cancelled": "云端操作已取消。",
	"Invalid cloud backup operation": "云备份操作无效。",
	"Invalid pull preview ID": "拉取预览 ID 无效。",
	"Unsafe path in backup": "备份中存在不安全的路径。",
	"Unexpected private metadata in backup": "备份中包含意外的私有元数据。",
	"Backup metadata cannot be a symbolic link": "备份元数据不能是符号链接。",
	"Invalid backup restore marker": "备份恢复标记无效。",
	"Unexpected cloud preview prefix": "云端预览前缀异常。",
	"Invalid COS object metadata": "COS 对象元数据无效。",
	"Cloud object exceeds the backup's declared size": "云端对象超过备份声明的大小。",
	"Unexpected COS listing prefix": "COS 列表前缀异常。",
	"Invalid COS listing pagination": "COS 列表分页无效。",
	"COS download failed or object size is invalid": "COS 下载失败，或对象大小无效。",
	"Invalid backup library ID": "备份素材库 ID 无效。",
	"Invalid upload checkpoint": "上传检查点无效。",
	"Backup resume state is too large": "备份续传状态过大。",
	"Cannot save backup progress": "无法保存备份进度。",
	"Open a library before creating a backup": "请先打开素材库，再创建备份。",
	"Choose a restore location outside the open library": "请选择当前素材库以外的位置进行恢复。",
	"App is shutting down": "应用正在退出。",
	"Library is changing or closing": "素材库正在切换或关闭。",
};

const prefixes: [string, string][] = [
	["Cloud file checksum mismatch: ", "云端文件校验和不匹配："],
	["Cloud update does not support links or special files: ", "云端更新不支持链接或特殊文件："],
	["File name is incompatible with Windows: ", "文件名与 Windows 不兼容："],
	["Case or Unicode-conflicting file name: ", "文件名存在大小写或 Unicode 冲突："],
	["Backup does not support links or special files: ", "备份不支持链接或特殊文件："],
	["Metadata changed during backup. Retry: ", "备份过程中元数据发生了变化，请重试："],
	["File changed while reading: ", "读取时文件发生了变化："],
	["File changed during preview. Retry: ", "预览过程中文件发生了变化，请重试："],
	["File changed during backup. Retry: ", "备份过程中文件发生了变化，请重试："],
	["Cloud file verification failed: ", "云端文件校验失败："],
];

function parameterized(error: string): string | undefined {
	const http = /^COS download failed \(HTTP (\d+)\)$/.exec(error);
	if (http) return `COS 下载失败（HTTP ${http[1]}）`;
	const cos = /^COS ([A-Za-z]+): ([A-Za-z0-9_]+)(?: \(HTTP (\d+)\))?$/.exec(error);
	if (cos) return `COS ${cos[1]}：${cos[2]}${cos[3] ? `（HTTP ${cos[3]}）` : ""}`;
	for (const [prefix, label] of prefixes) if (error.startsWith(prefix)) return `${label}${error.slice(prefix.length)}`;
	return undefined;
}

/** Cloud settings shows these messages. Chinese follows the interface language; other languages keep the English text. */
export function cloudErrorMessage(language: AppLanguage, error: string): string {
	const busy = libraryFolderBusyPath(error);
	if (busy !== undefined) return messagesFor(language).settings.cloud.libraryFolderBusy(busy);
	if (language !== "zh-CN") return error;
	const saved = /^(.*); local backup status could not be saved$/.exec(error);
	if (saved?.[1]) {
		const detail = cloudErrorMessage(language, saved[1]).replace(/。$/, "");
		return `${detail}，本地备份状态未能保存。`;
	}
	return parameterized(error) ?? zh[error] ?? error;
}
