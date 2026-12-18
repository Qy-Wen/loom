import { createReadStream } from "node:fs";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { realpath, rm, stat } from "node:fs/promises";
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { Readable } from "node:stream";
import { ensureWindowsSandboxInstalled, setProcessSandboxEnabled, setProcessSandboxFailureHandler } from "@loom/core/sandbox";
import { loomConfigDir, migrateLoomHome } from "./loom-home.ts";
import { processSandboxActive } from "../shared/agent-sandbox.ts";
import {
	LocalCore,
	assetTypeFromPath,
	resolveMediaBinary,
	type DescribeOptions,
	type EmbedOptions,
	type EmbeddingProvider,
	type RerankProvider,
	type LibraryChange,
	type LibrarySnapshot,
	type PropertyType,
	type PropertyValue,
	type ThumbnailVariant,
} from "@loom/core";
import {
	gradeSiblingRelative,
	gradeVideoSiblingRelative,
	isGradeableVideo,
	isGradeExportPath,
	isGradeVideoExportPath,
} from "@loom/core/grade";
import { sweepStaleTemp, TEMP_ROOT_NAME } from "@loom/core/temp";
import {
	parseAgentPermissionLevel,
	type LoomAgentOptions,
} from "@loom/agent";
import { appendAppLog, appLogDirectory } from "./desktop/app-log.ts";
import { ChatService } from "./chat/chat-service.ts";
import { CloudBackupController } from "./cloud-backup/controller.ts";
import { CloudConfigStore } from "./cloud-backup/config.ts";
import { createObjectStore } from "./cloud-backup/providers.ts";
import { captureSnapshot, type Snapshot as BackupSnapshot } from "./cloud-backup/snapshot.ts";
import { recoverPull, type PullInstallation } from "./cloud-backup/pull-install.ts";
import { publishCloudBackup, registerCloudBackupIpc } from "./cloud-backup/ipc.ts";
import { chatRecord } from "./chat/chat-record.ts";
import { composerAssetsAtSend, takeComposerAssets } from "./composer/composer-assets.ts";
import { composerAssetsFromPickedFiles, draftsFromAssets } from "./composer/composer-library-pick.ts";
import { stageComposerInput, takeComposerImages } from "./composer/composer-images.ts";
import { attachComposerFiles, composerFilePaths } from "./composer/composer-import.ts";
import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, protocol, screen, shell, type IpcMainInvokeEvent, type MenuItemConstructorOptions } from "electron";
import { applyAppIcon, loadAppIcon } from "./desktop/app-icon.ts";
import { hasDevTraceSubscriber, publishDevTrace, publishDevTraceLanguage, registerDevTraceIpc } from "./dev-trace-window.ts";
import { clearLibraryClipboard, clipboardHasFiles, readFileClipboard, readLibraryClipboard, writeLibraryClipboard } from "./desktop/file-clipboard.ts";
import { pasteConflictResolver, resolvePasteConflict } from "./desktop/paste-conflicts.ts";
import { type AgentServer, startAgentServer } from "./chat/agent-server.ts";
import { systemPromptForLibrary } from "./chat/agent-prompt.ts";
import { ToolExecutor } from "@loom/agent/tools";
import { createAppToolCatalog } from "./tools/catalog.ts";
import { CanvasStore } from "./canvas/store.ts";
import { saveCanvasBeforeWindowClose } from "./canvas/window-close.ts";
import { TextFileStore } from "./storage/text-file.ts";
import { registerTextDocumentIpc } from "./storage/text-document-ipc.ts";
import { WebToolsService } from "./web/web-service.ts";
import {
	mergeMcpServers,
	modelChangeNotes,
	publicMcpServer,
	publicModelSlot,
	type PublicSettings,
	type SettingsPatch,
} from "./tools/settings-tools.ts";
import { McpHost } from "./mcp/host.ts";
import { McpServiceController } from "./mcp-service/controller.ts";
import { McpServiceStore } from "./mcp-service/store.ts";
import { parseMcpServiceSettings } from "../shared/mcp-service.ts";
import { McpSettingsStore } from "./mcp/store.ts";
import { SerialQueue } from "./storage/serial-queue.ts";
import { AgentInstructionsStore } from "./settings/agent-instructions-store.ts";
import { AgentSandboxStore } from "./settings/agent-sandbox-store.ts";
import { AgentStatsStore } from "./chat/agent-stats-store.ts";
import { parseByteRange } from "./desktop/byte-range.ts";
import { type AgentEndpoint, type AssetContextAction, type AssetTabContextAction, type CanvasContextAction, type CanvasContextState, type FolderContextAction, type LibraryContextAction, type LibraryCreateAction, type EditorClipboardAction, type EditorContextAction, type EditorContextState, type MarkdownContextAction, type MarkdownContextState, type MarkdownDropAction, type MarkdownFormat, type TableContextAction, type TableContextState, type UiSelectionDraft, IPC, markdownFormats } from "../shared/ipc.ts";
import { markdownEmbedLayout } from "../shared/markdown-reference.ts";
import { MARKDOWN_DEFAULT_FOLD_LEVELS, type MarkdownDefaultFoldLevel } from "../shared/markdown-file.ts";
import { getUiSelection, parseUiSelectionDraft, setUiSelection } from "./composer/ui-selection.ts";
import { parseGeneralSettingsPatch, resolveAppLanguage } from "../shared/general-settings.ts";
import { messagesFor, uiPlatform, type Messages, type UiPlatform } from "../shared/locale.ts";
import type { McpServerDraft, McpSettingsPatch } from "../shared/mcp-settings.ts";
import type { ModelProbeDraft, ModelSettingsPatch } from "../shared/model-settings.ts";
import { createHttpEmbeddingProvider } from "./models/embedding-provider.ts";
import { createHttpRerankProvider } from "./models/rerank-provider.ts";
import { createHttpAudioProvider, createHttpVideoVlmProvider, createHttpVlmProvider } from "./models/vlm-provider.ts";
import { probeModelSlot } from "./models/model-probe.ts";
import { configFromDraft } from "./mcp/store.ts";
import { AgentPermissionStore } from "./settings/agent-permission-store.ts";
import { CommandAllowStore } from "./settings/command-allow-store.ts";
import type { CommandAllowView } from "@loom/agent/tool-permission";
import { GeneralSettingsStore } from "./settings/general-settings-store.ts";
import { applyAppearance, watchSystemTheme, windowColors } from "./appearance.ts";
import { LastLibraryStore, lastLibraryStillOpenable } from "./desktop/last-library-store.ts";
import { ModelSettingsStore, settingsView } from "./models/model-settings-store.ts";
import { createChatStorage, electronSecretCipher } from "./models/chat-storage.ts";
import { DeviceIdStore } from "./models/device-id-store.ts";
import { setStorageRecoveryLogger } from "./storage/file.ts";
import { guardWindow, watchRenderer } from "./desktop/window-guard.ts";
import { allowHtmlPreview, guardPreviewGuest } from "./desktop/html-preview.ts";
import { HTML_PREVIEW_SCHEME } from "../shared/html-preview.ts";
import { EDITOR_EXTENSION_SCHEME } from "../shared/editor-extension.ts";
import { allowEditorExtension } from "./editor-extensions/guest.ts";
import { registerEditorExtensionIpc } from "./editor-extensions/ipc.ts";
import { EditorPackages } from "./editor-extensions/packages.ts";
import { ChatModelService } from "./models/chat-model-service.ts";
import { applyChatSettingsPatch, parseChatSettingsPatch, publicChatSettings } from "./tools/chat-settings-tools.ts";
import { builtinProviders } from "@earendil-works/pi-ai/providers/all";
import { SkillsService } from "./skills/skills-service.ts";
import { registerSkillsIpc } from "./skills/skills-ipc.ts";

const ASSET_SCHEME = "loom-asset";
const DEFAULT_CDP_PORT = "9344";

let writeAppLog = (_message: string): void => {};

function appLog(message: string): void {
	writeAppLog(message);
}

function logErrorText(error: unknown): string {
	if (error instanceof Error) return error.stack ?? error.message;
	return String(error);
}

function logMediaBinaries(): void {
	for (const program of ["ffmpeg", "ffprobe"] as const) {
		try {
			appLog(`${program} ${resolveMediaBinary(program)}`);
		} catch (error) {
			appLog(`${program} unavailable: ${error instanceof Error ? error.message : String(error)}`);
		}
	}
}

function configureAutomation(): void {
	if (process.env.LOOM_E2E === "1") {
		app.setPath("userData", process.env.LOOM_E2E_USER_DATA?.trim() || join(tmpdir(), TEMP_ROOT_NAME, "e2e", String(process.pid)));
		// A test run opens and closes many windows. On macOS a "prohibited" app never becomes the frontmost
		// one, so it cannot pull the user away from what they are doing. LOOM_E2E_VISIBLE=1 turns this off.
		if (process.platform === "darwin" && process.env.LOOM_E2E_VISIBLE !== "1") app.setActivationPolicy("prohibited");
		return;
	}
	if (app.isPackaged || process.env.LOOM_CDP_PORT === "0") return;
	const port = process.env.LOOM_CDP_PORT?.trim() || DEFAULT_CDP_PORT;
	app.commandLine.appendSwitch("remote-debugging-port", port);
	app.commandLine.appendSwitch("remote-debugging-address", "127.0.0.1");
	app.commandLine.appendSwitch("remote-allow-origins", `http://127.0.0.1:${port}`);
	console.log(`[loom:e2e] CDP http://127.0.0.1:${port}`);
}

configureAutomation();
// Multiple windows share one main-process owner; another app process must not open the same durable store.
const ownsAppInstance = app.requestSingleInstanceLock();
if (!ownsAppInstance) app.exit(0);
app.on("second-instance", () => { BrowserWindow.getAllWindows()[0]?.focus(); });

type ContextMenuItem<T> =
	| { type: "separator" }
	| { label: string; submenu: ContextMenuItem<T>[] }
	| { label: string; enabled?: boolean; checked?: boolean; click: () => T };

async function uiCopy(): Promise<{ t: Messages; platform: UiPlatform }> {
	const choice = generalSettings ? (await generalSettings.load()).language : "system";
	return {
		t: messagesFor(resolveAppLanguage(choice, app.getLocale())),
		platform: uiPlatform(process.platform),
	};
}

/** Shared text actions; history and selection are owned by the renderer, not Chromium's edit history. */
function editorMenuItems(t: Messages, state: EditorContextState): ContextMenuItem<EditorContextAction>[] {
	const items: ContextMenuItem<EditorContextAction>[] = [
		{ label: t.menu.undo, enabled: !state.readOnly && state.canUndo, click: () => "undo" },
		{ label: t.menu.redo, enabled: !state.readOnly && state.canRedo, click: () => "redo" },
		{ type: "separator" },
		{ label: t.menu.cut, enabled: !state.readOnly && state.canCopy, click: () => "cut" },
		{ label: t.menu.copy, enabled: state.canCopy, click: () => "copy" },
		{ label: t.menu.paste, enabled: !state.readOnly && !!clipboard.readText(), click: () => "paste" },
		{ type: "separator" },
		{ label: t.menu.selectAll, click: () => "select_all" },
	];
	if (state.canAddToChat) items.unshift({ label: t.menu.addToChat, click: () => "add_to_chat" }, { type: "separator" });
	return items;
}

function markdownMenuItems(t: Messages, state: MarkdownContextState): ContextMenuItem<MarkdownContextAction>[] {
	if (state.embed) {
		const items: ContextMenuItem<MarkdownContextAction>[] = [
			{ label: t.menu.openEmbed, click: () => "open_embed" },
			{ label: t.menu.editEmbed, enabled: !state.readOnly, click: () => "edit_embed" },
		];
		if (state.removeEmbed) items.push({ label: t.menu.removeEmbed, enabled: !state.readOnly, click: () => "remove_embed" });
		return items;
	}
	const items: ContextMenuItem<MarkdownContextAction>[] = editorMenuItems(t, state);
	if (state.readOnly) return items;
	const labels = { ...t.preview.insertCommands, ...t.menu.format };
	const group = (formats: readonly MarkdownFormat[]): ContextMenuItem<MarkdownFormat>[] => formats.flatMap((format) => {
		const checked = state.formats[format];
		return checked === undefined ? [] : [{ label: labels[format], checked, click: () => format }];
	});
	const inline = group(markdownFormats.inline);
	const block = group(markdownFormats.block);
	if (inline.length || block.length) {
		const submenu: ContextMenuItem<MarkdownFormat>[] = [...inline];
		if (inline.length && block.length) submenu.push({ type: "separator" });
		submenu.push(...block);
		items.push({ type: "separator" }, { label: t.menu.format.label, submenu });
	}
	return items;
}

function libraryCreateMenuItems(t: Messages, filesEnabled = true): ContextMenuItem<LibraryCreateAction>[] {
	return [
		{ label: t.menu.newFolder, click: () => "new_folder" },
		{ label: t.menu.newMdFile, enabled: filesEnabled, click: () => "new_md_file" },
		{ label: t.canvas.newCanvas, enabled: filesEnabled, click: () => "new_canvas" },
	];
}

function popupContextMenu<T>(
	event: IpcMainInvokeEvent,
	items: ContextMenuItem<T>[],
	anchor?: { x: number; y: number },
): Promise<T | null> {
	const owner = BrowserWindow.fromWebContents(event.sender) ?? undefined;
	const zoom = anchor ? event.sender.getZoomFactor() : 1;
	const position = anchor && Number.isFinite(anchor.x) && Number.isFinite(anchor.y)
		? { x: Math.round(anchor.x * zoom), y: Math.round(anchor.y * zoom) }
		: undefined;
	return new Promise((resolveAction) => {
		let chosen: T | null = null;
		const toTemplate = (item: ContextMenuItem<T>): MenuItemConstructorOptions => {
			if (!("label" in item)) return { type: "separator" };
			if ("submenu" in item) return { label: item.label, submenu: item.submenu.map(toTemplate) };
			return {
				label: item.label,
				enabled: item.enabled,
				...(item.checked === undefined ? {} : { type: "checkbox", checked: item.checked }),
				click: () => { chosen = item.click(); },
			};
		};
		const menu = Menu.buildFromTemplate(items.map(toTemplate));
		menu.popup({
			window: owner,
			...position,
			callback: () => {
				owner?.focus();
				event.sender.focus();
				resolveAction(chosen);
			},
		});
	});
}

protocol.registerSchemesAsPrivileged([
	{
		scheme: ASSET_SCHEME,
		privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true },
	},
	{ scheme: HTML_PREVIEW_SCHEME, privileges: { standard: true, secure: true } },
	{ scheme: EDITOR_EXTENSION_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } },
]);

const localCore = new LocalCore();
const canvasStore = new CanvasStore(localCore);
const markdownStore = new TextFileStore(localCore, "Markdown");
const htmlStore = new TextFileStore(localCore, "HTML");
const workbenchContents = new WeakSet<Electron.WebContents>();
const editorPackages = new EditorPackages(join(loomConfigDir(process.env.LOOM_E2E === "1", app.getPath("userData")), "editor-extensions"));
const allowEditorGuest = allowEditorExtension(editorPackages);
const allowHtmlGuest = allowHtmlPreview(localCore, htmlStore, async (guest, path) => {
	const { t } = await uiCopy();
	if (guest.isDestroyed()) return false;
	const host = guest.hostWebContents;
	const window = host && BrowserWindow.fromWebContents(host);
	if (!window || window.isDestroyed()) return false;
	const lifetime = new AbortController();
	const cancel = () => lifetime.abort();
	guest.once("destroyed", cancel);
	try {
		const { response } = await dialog.showMessageBox(window, {
			type: "question",
			title: t.preview.midiPermissionTitle,
			message: t.preview.midiPermissionMessage(path),
			detail: t.preview.midiPermissionDetail,
			buttons: [t.common.cancel, t.preview.midiPermissionAllow],
			defaultId: 0,
			cancelId: 0,
			noLink: true,
			signal: lifetime.signal,
		});
		return response === 1;
	} finally { if (!guest.isDestroyed()) guest.removeListener("destroyed", cancel); }
});
const toolCatalog = createAppToolCatalog(localCore, {
	assets: {
		embedAsset: embedAssetWithSettings,
		embeddingProvider: embeddingProviderFromSettings,
		rerankProvider: rerankProviderFromSettings,
		describeImage: describeImageWithSettings,
		describeVideo: describeVideoWithSettings,
		describeAudio: describeAudioWithSettings,
	},
	settings: {
		read: (chatProvider) => readPublicSettings(chatProvider),
		apply: (patch) => applySettingsPatch(patch),
	},
}, canvasStore);
const toolExecutor = new ToolExecutor(toolCatalog);
const BUILTIN_TOOLS = toolExecutor.agentTools(() => localCore.bindLibraryTasks());
const AGENT_OPTIONS: LoomAgentOptions = {
	systemPrompt: systemPromptForLibrary(null),
	tools: [...BUILTIN_TOOLS],
};
const settingsWrites = new SerialQueue();
let modelSettings: ModelSettingsStore | null = null;
let chatModels: ChatModelService | null = null;
let mcpSettings: McpSettingsStore | null = null;
let lastLibrary: LastLibraryStore | null = null;
let generalSettings: GeneralSettingsStore | null = null;
let agentPermission: AgentPermissionStore | null = null;
let commandAllows: CommandAllowStore | null = null;
let agentInstructions: AgentInstructionsStore | null = null;
let agentSandbox: AgentSandboxStore | null = null;
let agentStats: AgentStatsStore | null = null;
let mcpHost: McpHost | null = null;
let mcpService: McpServiceController | null = null;
let skillsService: SkillsService | null = null;
let agentServer: AgentServer | null = null;
let shutdownStarted = false;
let gradePreview: AbortController | null = null;
// Keep the library agent owner and LocalCore on the same root across overlapping open requests.
let libraryTransition: Promise<void> = Promise.resolve();
let openingLibrary = false;
let cloudBackup: CloudBackupController | undefined;
let pendingLibraryChanges: LibraryChange[] = [];
let chat: ChatService | null = null;

function requireChat(): ChatService {
	if (!chat) throw new Error("Agent runtime not started");
	return chat;
}

function sendLibraryChange(change: LibraryChange): void {
	for (const window of BrowserWindow.getAllWindows()) {
		if (!window.isDestroyed()) window.webContents.send(IPC.libraryChanged, change);
	}
}

const MIME_TYPES: Record<string, string> = {
	".aac": "audio/aac",
	".avi": "video/x-msvideo",
	".avif": "image/avif",
	".bmp": "image/bmp",
	".csv": "text/csv; charset=utf-8",
	".flac": "audio/flac",
	".gif": "image/gif",
	".heic": "image/heic",
	".htm": "text/html; charset=utf-8",
	".html": "text/html; charset=utf-8",
	".jpeg": "image/jpeg",
	".jpg": "image/jpeg",
	".json": "application/json; charset=utf-8",
	".m4a": "audio/mp4",
	".m4v": "video/mp4",
	".md": "text/markdown; charset=utf-8",
	".mkv": "video/x-matroska",
	".mov": "video/quicktime",
	".mp3": "audio/mpeg",
	".mp4": "video/mp4",
	".ogg": "audio/ogg",
	".pdf": "application/pdf",
	".png": "image/png",
	".svg": "image/svg+xml",
	".txt": "text/plain; charset=utf-8",
	".wav": "audio/wav",
	".webm": "video/webm",
	".tif": "image/tiff",
	".tiff": "image/tiff",
	".webp": "image/webp",
};

/**
 * Expose preview bytes by asset UUID rather than leaking absolute paths to the
 * renderer. Range responses are required for seeking in audio/video elements.
 */
function registerAssetProtocol(): void {
	protocol.handle(ASSET_SCHEME, async (request) => {
		try {
			const url = new URL(request.url);
			if (url.hostname === "chat-image" || url.hostname === "chat-queue-image") {
				const match = /^\/([1-9]\d*)\/([1-9]\d*)\/(\d+)$/.exec(url.pathname);
				const chat = requireChat();
				const image = match && await (url.hostname === "chat-image"
					? chat.getChatImage(match[1]!, match[2]!, Number(match[3]))
					: chat.getQueuedChatImage(match[1]!, match[2]!, Number(match[3])));
				if (!image || !/^image\/[a-z0-9.+-]+$/i.test(image.mimeType)) return new Response("Image not found", { status: 404 });
				return new Response(Buffer.from(image.data, "base64"), { headers: { "Content-Type": image.mimeType, "Cache-Control": "no-store", "Access-Control-Allow-Origin": "*" } });
			}
			if (url.hostname === "thumb" || url.hostname === "poster" || url.hostname === "waveform") {
				const variant = url.hostname === "thumb" ? "square" : url.hostname;
				return await thumbnailResponse(decodeURIComponent(url.pathname.slice(1)), url.searchParams.has("v"), request, variant);
			}
			if (url.hostname !== "asset") return new Response("Not found", { status: 404 });

			const assetId = decodeURIComponent(url.pathname.slice(1));
			const filePath = await localCore.getAssetFilePath(assetId);
			if (!filePath) return new Response("Asset not found", { status: 404 });

			const info = await stat(filePath);
			if (!info.isFile()) return new Response("Asset not found", { status: 404 });

			const range = parseByteRange(request.headers.get("range"), info.size);
			const start = range?.start ?? 0;
			const end = range?.end ?? Math.max(0, info.size - 1);
			const contentType = MIME_TYPES[extname(filePath).toLowerCase()] ?? "application/octet-stream";
			const headers = new Headers({
				"Accept-Ranges": "bytes",
				"Access-Control-Allow-Origin": "*",
				"Content-Length": String(info.size === 0 ? 0 : end - start + 1),
				"Content-Type": contentType,
			});
			if (contentType.startsWith("text/html")) {
				headers.set("Content-Security-Policy", "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; base-uri 'none'; form-action 'none'");
			}
			if (range) headers.set("Content-Range", `bytes ${start}-${end}/${info.size}`);
			if (request.method === "HEAD" || info.size === 0) {
				return new Response(null, { status: range ? 206 : 200, headers });
			}

			const stream = createReadStream(filePath, { start, end });
			return new Response(Readable.toWeb(stream) as ReadableStream, {
				status: range ? 206 : 200,
				headers,
			});
		} catch (error) {
			console.error("Failed to serve asset preview", error);
			return new Response("Failed to load asset", { status: 500 });
		}
	});
}

/**
 * A cached media preview. A URL that carries `?v=` names one version of the file, so Chromium
 * may keep it forever; without it the response is revalidated against its ETag.
 */
async function thumbnailResponse(assetId: string, versioned: boolean, request: Request, variant: ThumbnailVariant): Promise<Response> {
	const file = await localCore.getThumbnailPath(assetId, request.signal, variant);
	if (!file) return new Response("No thumbnail", { status: 404, headers: { "Cache-Control": "no-store" } });
	const info = await stat(file);
	const etag = `"${info.size}-${Math.round(info.mtimeMs)}"`;
	const headers = new Headers({
		ETag: etag,
		"Access-Control-Allow-Origin": "*",
		"Cache-Control": versioned ? "public, max-age=31536000, immutable" : "no-cache",
	});
	if (request.headers.get("if-none-match") === etag) return new Response(null, { status: 304, headers });
	headers.set("Content-Type", "image/webp");
	headers.set("Content-Length", String(info.size));
	if (request.method === "HEAD") return new Response(null, { status: 200, headers });
	return new Response(Readable.toWeb(createReadStream(file)) as ReadableStream, { status: 200, headers });
}

function createWindow(): void {
	const mac = process.platform === "darwin";
	const windows = process.platform === "win32";
	const hiddenTestWindow = process.env.LOOM_E2E === "1" && process.env.LOOM_E2E_VISIBLE !== "1";
	const windowsPreview = mac && !app.isPackaged && Boolean(process.env.ELECTRON_RENDERER_URL)
		&& process.env.VITE_LOOM_WINDOWS_PREVIEW === "1";
	const colors = windowColors();
	const workArea = screen.getPrimaryDisplay().workAreaSize;
	const win = new BrowserWindow({
		width: Math.min(1380, workArea.width),
		height: Math.min(800, workArea.height),
		minWidth: 860,
		minHeight: 600,
		icon: loadAppIcon(),
		backgroundColor: colors.background,
		// Test runs open and close many windows. Keep them off the user's desktop (see LOOM_E2E_VISIBLE).
		show: !hiddenTestWindow,
		// In the preview, keep native macOS controls above the simulated Windows toolbar.
		titleBarStyle: windowsPreview ? "default" : mac ? "hiddenInset" : "hidden",
		...(mac && !windowsPreview && { trafficLightPosition: { x: 14, y: 13 } }),
		...(!mac && !windows && { titleBarOverlay: { color: colors.titleBar, symbolColor: colors.titleBarSymbol, height: 40 } }),
		webPreferences: {
			preload: join(import.meta.dirname, "../preload/index.mjs"),
			// Hidden Windows windows need an offscreen surface for Playwright screenshots and input.
			offscreen: windows && hiddenTestWindow,
			sandbox: false,
			webviewTag: true,
		},
	});

	workbenchContents.add(win.webContents);
	guardWindow(win, {
		trusted: process.env.ELECTRON_RENDERER_URL
			? { devOrigin: process.env.ELECTRON_RENDERER_URL }
			: { rendererDir: pathToFileURL(join(import.meta.dirname, "../renderer") + sep).href },
		openExternal: (url) => shell.openExternal(url),
		allowWebview: (preferences, params) => allowHtmlGuest(preferences, params) || allowEditorGuest(preferences, params),
		onBlocked: (reason, url) => appLog(`${reason}: ${url.slice(0, 200)}`),
	});
	win.webContents.on("did-attach-webview", (_event, contents) => guardPreviewGuest(contents));
	watchRenderer(win, appLog);
	saveCanvasBeforeWindowClose(win);

	if (process.env.ELECTRON_RENDERER_URL) {
		void win.loadURL(process.env.ELECTRON_RENDERER_URL);
	} else {
		void win.loadFile(join(import.meta.dirname, "../renderer/index.html"));
	}

	const sendFullscreen = (fullscreen: boolean) => {
		if (!win.isDestroyed()) win.webContents.send(IPC.fullscreenChanged, fullscreen);
	};
	win.on("enter-full-screen", () => sendFullscreen(true));
	win.on("leave-full-screen", () => sendFullscreen(false));
	if (windows) {
		const sendMaximized = () => {
			if (!win.isDestroyed()) win.webContents.send(IPC.maximizedChanged, win.isMaximized());
		};
		win.on("maximize", sendMaximized);
		win.on("unmaximize", sendMaximized);
		win.on("restore", sendMaximized);
	}
}

async function applyProcessSandbox(): Promise<void> {
	if (!agentSandbox) throw new Error("Settings store not started");
	const setting = await agentSandbox.load();
	await setProcessSandboxEnabled(processSandboxActive(setting, requireChat().getPermissionLevel()));
	// Dev installs the sandbox from pnpm install. A packaged app has no
	// postinstall, so Windows asks for the one-time administrator consent here.
	if (!app.isPackaged) return;
	const note = await ensureWindowsSandboxInstalled();
	if (note) appLog(note);
}

function requireChatModels(): ChatModelService {
	if (!chatModels) throw new Error("Chat runtime not started");
	return chatModels;
}

function notifyChatSettingsChanged(): void {
	// Keys and providers change the web tools; sync is a no-op unless availability flipped.
	if (chatModels && generalSettings) void syncWebTools().catch((error) => appLog(`Failed to sync web tools: ${logErrorText(error)}`));
	for (const window of BrowserWindow.getAllWindows()) {
		if (!window.isDestroyed()) window.webContents.send(IPC.chatSettingsChanged);
	}
}

/** One pending prompt at a time; a login flow stays inside a single renderer request. */
const loginPromptState = {
	pending: undefined as ((value: string) => void) | undefined,
	reject: undefined as ((reason: Error) => void) | undefined,
	signal: undefined as AbortController | undefined,
};

function askLoginPrompt(window: Electron.BrowserWindow | undefined, providerId: string, type: "api_key" | "oauth", prompt: import("@earendil-works/pi-ai").AuthPrompt & { initialValue?: string }, signal?: AbortSignal): Promise<string> {
	return new Promise<string>((resolve, reject) => {
		loginPromptState.pending = resolve;
		loginPromptState.reject = reject;
		const abort = () => { loginPromptState.pending = undefined; loginPromptState.reject = undefined; reject(new Error("Login canceled")); };
		if (signal) signal.addEventListener("abort", abort, { once: true });
		const target = window ?? BrowserWindow.getAllWindows()[0];
		if (!target || target.isDestroyed()) { abort(); return; }
		target.webContents.send(IPC.chatLoginPrompt, { ...prompt, providerId, authType: type });
	});
}

function registerChatIpc(): void {
	ipcMain.handle(IPC.getChatSettings, async () => await requireChatModels().view());
	ipcMain.handle(IPC.saveChatSettings, async (_event, raw: unknown) => settingsWrites.run(async () => {
		const service = requireChatModels();
		await service.save(raw as Parameters<ChatModelService["save"]>[0]);
		notifyChatSettingsChanged();
		return service.view();
	}));
	ipcMain.handle(IPC.patchChatSettings, async (_event, raw: unknown) => settingsWrites.run(async () => {
		const service = requireChatModels();
		await applyChatSettingsPatch(service, parseChatSettingsPatch(raw));
		notifyChatSettingsChanged();
		return service.view();
	}));
	ipcMain.handle(IPC.chatProviderCatalog, (): import("../shared/ipc.ts").ChatProviderCatalogEntry[] =>
		builtinProviders().map((provider) => ({
			id: provider.id,
			name: provider.name,
			apiKeyAuth: !!provider.auth.apiKey?.login,
			oauthAuth: !!provider.auth.oauth,
		})),
	);
	ipcMain.handle(IPC.chatLogin, async (event, providerId: string, type: "api_key" | "oauth") => {
		if (typeof providerId !== "string" || (type !== "api_key" && type !== "oauth")) throw new Error("Invalid login request");
		const window = BrowserWindow.fromWebContents(event.sender) ?? undefined;
		const controller = new AbortController();
		loginPromptState.signal?.abort();
		loginPromptState.signal = controller;
		const notify = (value: import("@earendil-works/pi-ai").AuthEvent): void => {
			const target = window ?? BrowserWindow.getAllWindows()[0];
			if (!target || target.isDestroyed()) return;
			target.webContents.send(IPC.chatLoginPrompt, { ...value, providerId, authType: type });
		};
		try {
			await requireChatModels().login(providerId, type, {
				signal: controller.signal,
				prompt: (prompt) => askLoginPrompt(window, providerId, type, prompt, controller.signal),
				notify,
			}, { signal: controller.signal });
			notifyChatSettingsChanged();
		} finally {
			loginPromptState.pending = undefined;
			loginPromptState.reject = undefined;
			if (loginPromptState.signal === controller) loginPromptState.signal = undefined;
		}
	});
	ipcMain.handle(IPC.chatLoginResponse, async (_event, value: unknown) => {
		if (typeof value !== "string") throw new Error("Login answer must be text");
		const resolve = loginPromptState.pending;
		if (!resolve) throw new Error("No login prompt is waiting");
		loginPromptState.pending = undefined;
		loginPromptState.reject = undefined;
		resolve(value);
	});
	ipcMain.handle(IPC.chatLogout, async (_event, providerId: unknown) => {
		if (typeof providerId !== "string") throw new Error("Invalid logout request");
		await requireChatModels().logout(providerId);
		notifyChatSettingsChanged();
	});
	ipcMain.handle(IPC.chatCancelLogin, async () => {
		const reject = loginPromptState.reject;
		loginPromptState.pending = undefined;
		loginPromptState.reject = undefined;
		loginPromptState.signal?.abort();
		loginPromptState.signal = undefined;
		reject?.(new Error("Login canceled"));
	});
	ipcMain.handle(IPC.chatRefresh, async () => {
		const service = requireChatModels();
		await service.refresh({ allowNetwork: true });
		notifyChatSettingsChanged();
		return service.view();
	});
}

const activePastes = new Set<number>();
const clipboardRequests = new SerialQueue();

async function libraryItemPaths(assetIds: string[], folders: string[]): Promise<string[]> {
	const paths: string[] = [];
	for (const assetId of assetIds) {
		const path = await localCore.getAssetFilePath(assetId);
		if (path) paths.push(path);
	}
	for (const folder of folders) paths.push(localCore.getFolderFilePath(folder));
	return paths;
}

async function pasteWithConflicts(event: IpcMainInvokeEvent, absolutePaths: string[], destFolder: string, move: boolean) {
	const owner = BrowserWindow.fromWebContents(event.sender);
	if (!owner || owner.isDestroyed()) throw new Error("Paste window is closed");
	const senderId = event.sender.id;
	if (activePastes.has(senderId)) throw new Error("A paste is already in progress");
	activePastes.add(senderId);
	const controller = new AbortController();
	const cancel = () => controller.abort();
	const unsubscribe = localCore.subscribeLibrary((change) => { if (change.type === "reset") cancel(); });
	event.sender.once("destroyed", cancel);
	event.sender.once("did-start-navigation", cancel);
	try {
		controller.signal.throwIfAborted();
		return await localCore.pastePathsInto(absolutePaths, destFolder, move, pasteConflictResolver(event.sender, controller.signal), controller.signal);
	} finally {
		controller.abort();
		unsubscribe();
		event.sender.removeListener("destroyed", cancel);
		event.sender.removeListener("did-start-navigation", cancel);
		activePastes.delete(senderId);
	}
}

function registerIpc(): void {
	registerEditorExtensionIpc(editorPackages);
	registerTextDocumentIpc(localCore, editorPackages, { markdown: markdownStore, html: htmlStore }, workbenchContents);
	ipcMain.handle(IPC.getAgentEndpoint, (): AgentEndpoint => {
		if (!agentServer) throw new Error("Agent server not started");
		return agentServer.endpoint;
	});

	ipcMain.handle(IPC.isFullscreen, (event): boolean => {
		return BrowserWindow.fromWebContents(event.sender)?.isFullScreen() ?? false;
	});
	ipcMain.handle(IPC.isMaximized, (event): boolean => {
		return BrowserWindow.fromWebContents(event.sender)?.isMaximized() ?? false;
	});
	ipcMain.on(IPC.windowAction, (event, action: unknown) => {
		if (process.platform !== "win32") return;
		const window = BrowserWindow.fromWebContents(event.sender);
		if (!window || window.isDestroyed()) return;
		switch (action) {
			case "minimize":
				window.minimize();
				break;
			case "toggleMaximize":
				if (window.isMaximized()) window.unmaximize();
				else window.maximize();
				break;
			case "close":
				window.close();
				break;
		}
	});

	ipcMain.handle(IPC.getLibrarySnapshot, (): Promise<LibrarySnapshot> => {
		return localCore.getLibrarySnapshot();
	});

	ipcMain.handle(IPC.setFavorite, (_event, assetId: string, favorite: boolean): Promise<void> => {
		return localCore.setFavorite(assetId, favorite);
	});

	ipcMain.handle(IPC.addAssetTag, (_event, assetId: string, name: string): Promise<void> => {
		return localCore.addAssetTag(assetId, name);
	});

	ipcMain.handle(IPC.removeAssetTag, (_event, assetId: string, tagId: string): Promise<void> => {
		return localCore.removeAssetTag(assetId, tagId);
	});

	ipcMain.handle(IPC.openLibrary, async (event): Promise<LibrarySnapshot | null> => {
		const owner = BrowserWindow.fromWebContents(event.sender);
		const result = owner
			? await dialog.showOpenDialog(owner, { properties: ["openDirectory"] })
			: await dialog.showOpenDialog({ properties: ["openDirectory"] });
		if (result.canceled || !result.filePaths[0]) return null;
		return applyOpenedLibrary(result.filePaths[0]);
	});

	ipcMain.handle(IPC.openRecentLibrary, async (event, anchor: { x: number; y: number }): Promise<LibrarySnapshot | null> => {
		const { t } = await uiCopy();
		const recentRoots = await lastLibrary?.listRecent() ?? [];
		const available = await Promise.all(recentRoots.map(lastLibraryStillOpenable));
		let currentRoot: string | null = null;
		try {
			currentRoot = localCore.getLibraryRoot();
		} catch {
			// The menu is also available before a library is open.
		}
		const items = recentRoots.filter((_, index) => available[index]).map((path) => {
			const name = basename(path);
			const label = name ? `${name} — ${dirname(path)}` : path;
			return {
				label: process.platform === "win32" ? label.replaceAll("&", "&&") : label,
				checked: path === currentRoot,
				click: () => path,
			};
		});
		const path = await popupContextMenu<string | null>(event, items.length
			? items
			: [{ label: t.app.noRecentLibraries, enabled: false, click: () => null }], anchor);
		if (!path || path === currentRoot) return null;
		if (!(await lastLibraryStillOpenable(path))) throw new Error(t.app.recentLibraryUnavailable);
		return applyOpenedLibrary(path);
	});

	ipcMain.handle(
		IPC.showAssetContextMenu,
		async (event, assetId: string, single: boolean, tabs: boolean): Promise<AssetContextAction | null> => {
			if (!(await localCore.getAssetFilePath(assetId))) throw new Error("Asset not found");
			const favorite = (await localCore.getLibrarySnapshot()).favoriteAssetIds.includes(assetId);
			const { t, platform } = await uiCopy();
			return popupContextMenu<AssetContextAction>(event, [
				tabs
					? { label: t.menu.openInNewTab, click: () => "open_in_new_tab" }
					: { label: t.menu.openPreview, click: () => "open" },
				{ label: t.menu.addToChat, click: () => "add_to_chat" },
				{
					label: favorite ? t.menu.removeFromFavorites : t.menu.addToFavorites,
					click: () => favorite ? "unfavorite" : "favorite",
				},
				{ type: "separator" },
				...libraryCreateMenuItems(t),
				{ type: "separator" },
				{ label: t.menu.rename, enabled: single, click: () => "rename" },
				{ label: t.menu.cut, click: () => "cut" },
				{ label: t.common.copy, click: () => "copy" },
				{ label: t.menu.paste, enabled: await clipboardRequests.run(clipboardHasFiles), click: () => "paste" },
				{ type: "separator" },
				{ label: t.menu.copyPath, click: () => "copy_path" },
				{ label: t.menu.reveal(platform), click: () => "reveal" },
				{ type: "separator" },
				{ label: t.menu.moveToTrash(platform), click: () => "trash" },
			]);
		},
	);

	ipcMain.handle(IPC.showAssetTabContextMenu, async (event, pinned: boolean) => {
		const { t } = await uiCopy();
		return popupContextMenu<AssetTabContextAction>(event, [
			{ label: pinned ? t.tabs.unpin : t.tabs.pin, click: () => pinned ? "unpin" : "pin" },
			{ label: t.tabs.locateInFileTree, click: () => "locate" },
		]);
	});

	ipcMain.handle(
		IPC.showFolderContextMenu,
		async (event, relativePath: string, single: boolean): Promise<FolderContextAction | null> => {
			localCore.getFolderFilePath(relativePath);
			const { t, platform } = await uiCopy();
			const items: ContextMenuItem<FolderContextAction>[] = [
				...libraryCreateMenuItems(t, single),
				{ type: "separator" },
			];
			if (relativePath) items.push(
				{ label: t.menu.rename, enabled: single, click: () => "rename" },
				{ label: t.menu.cut, click: () => "cut" },
			);
			items.push(
				{ label: t.common.copy, click: () => "copy" },
				{ label: t.menu.paste, enabled: await clipboardRequests.run(clipboardHasFiles), click: () => "paste" },
				{ type: "separator" },
				{ label: t.menu.copyPath, click: () => "copy_path" },
				{ label: t.menu.reveal(platform), click: () => "reveal" },
			);
			if (relativePath) items.push(
				{ type: "separator" },
				{ label: t.menu.moveToTrash(platform), click: () => "trash" },
			);
			return popupContextMenu(event, items);
		},
	);

	ipcMain.handle(
		IPC.showLibraryContextMenu,
		async (event): Promise<LibraryContextAction | null> => {
			const { t } = await uiCopy();
			return popupContextMenu<LibraryContextAction>(event, [
				...libraryCreateMenuItems(t),
				{ label: t.menu.paste, enabled: await clipboardRequests.run(clipboardHasFiles), click: () => "paste" },
			]);
		},
	);

	ipcMain.handle(IPC.showCanvasContextMenu, async (event, { canGroup, canLocate }: CanvasContextState) => {
		const { t } = await uiCopy();
		const items: ContextMenuItem<CanvasContextAction>[] = [
			{ label: t.canvas.addFiles, click: () => "add_files" },
		];
		if (canGroup) items.push({ label: t.canvas.addGroup, click: () => "group" });
		if (canLocate) items.unshift({ label: t.canvas.locate, click: () => "locate" });
		return popupContextMenu(event, items);
	});

	ipcMain.handle(IPC.showEditorContextMenu, async (event, state: MarkdownContextState): Promise<MarkdownContextAction | null> => {
		const { t } = await uiCopy();
		return popupContextMenu(event, markdownMenuItems(t, state));
	});
	ipcMain.handle(IPC.showMarkdownOptionsMenu, async (event, anchor: { x: number; y: number }, current: MarkdownDefaultFoldLevel) => {
		const { t } = await uiCopy();
		return popupContextMenu<MarkdownDefaultFoldLevel>(event, [{
			label: t.preview.defaultFold,
			submenu: MARKDOWN_DEFAULT_FOLD_LEVELS.map((level) => ({
				label: t.preview.defaultFoldLevels[level - 1],
				checked: level === current,
				click: () => level === current ? 0 : level,
			})),
		}], anchor);
	});
	ipcMain.handle(IPC.showMarkdownDropMenu, async (event, nativeFilenames?: readonly string[]) => {
		if (nativeFilenames && !nativeFilenames.some((name) => markdownEmbedLayout(assetTypeFromPath(name), name))) return "link";
		const { t } = await uiCopy();
		return popupContextMenu<MarkdownDropAction>(event, [
			{ label: t.menu.insertFileLink, click: () => "link" },
			{ label: t.menu.embedFileContent, click: () => "embed" },
		]);
	});
	// The renderer restores the exact editor/cell focus before asking Chromium to send a real clipboard event.
	ipcMain.handle(IPC.runEditorClipboard, (event, action: EditorClipboardAction) => {
		if (action !== "cut" && action !== "copy" && action !== "paste") throw new Error("Invalid editor clipboard action");
		event.sender[action]();
	});

	ipcMain.handle(IPC.showTableContextMenu, async (event, state: TableContextState): Promise<TableContextAction | null> => {
		const { t } = await uiCopy();
		const textItems = editorMenuItems(t, state);
		if (state.readOnly) return popupContextMenu<TableContextAction>(event, textItems);
		return popupContextMenu<TableContextAction>(event, [
			...textItems,
			{ type: "separator" },
			{ label: t.menu.tableAddRowAbove, click: () => "add_row_above" },
			{ label: t.menu.tableAddRowBelow, click: () => "add_row_below" },
			{ label: t.menu.tableAddColumnLeft, click: () => "add_column_left" },
			{ label: t.menu.tableAddColumnRight, click: () => "add_column_right" },
			{ type: "separator" },
			{ label: t.menu.tableDeleteRow, enabled: state.canDeleteRow, click: () => "delete_row" },
			{ label: t.menu.tableDeleteColumn, enabled: state.canDeleteColumn, click: () => "delete_column" },
			{ type: "separator" },
			{ label: t.menu.tableAlignLeft, checked: state.align === "left", click: () => "align_left" },
			{ label: t.menu.tableAlignCenter, checked: state.align === "center", click: () => "align_center" },
			{ label: t.menu.tableAlignRight, checked: state.align === "right", click: () => "align_right" },
		]);
	});

	ipcMain.handle(IPC.renameAsset, (_event, assetId: string, filename: string) => {
		return localCore.runLibraryTask(() => localCore.renameAsset(assetId, filename, "filename"));
	});

	ipcMain.handle(IPC.duplicateAsset, (_event, assetId: string) => {
		return localCore.duplicateAsset(assetId);
	});

	ipcMain.handle(IPC.copyAssetsInto, (_event, assetIds: string[], destFolder: string) => {
		return localCore.copyAssetsInto(assetIds, destFolder);
	});

	ipcMain.handle(IPC.moveAssetsInto, (_event, assetIds: string[], destFolder: string) => {
		return localCore.moveAssetsInto(assetIds, destFolder);
	});

	ipcMain.handle(IPC.createFolder, (_event, parentRelativePath: string) => {
		return localCore.createFolder(parentRelativePath);
	});

	ipcMain.handle(IPC.createMarkdownFile, (_event, parentRelativePath: string) => {
		return localCore.runLibraryTask(() => localCore.createMarkdownFile(parentRelativePath));
	});

	ipcMain.handle(IPC.createCanvasFile, (_event, folder: unknown) => localCore.runLibraryTask(() => canvasStore.create(folder)));
	ipcMain.handle(IPC.readCanvas, (_event, id: string) => localCore.runLibraryTask(() => canvasStore.read(id)));
	ipcMain.handle(IPC.saveCanvas, (_event, id: string, document: unknown, revision: string) =>
		localCore.runLibraryTask(() => canvasStore.save(id, document, revision)));
	ipcMain.handle(IPC.readMarkdown, (_event, id: string) => localCore.runLibraryTask(() => markdownStore.read(id)));

	ipcMain.handle(IPC.renameFolder, (_event, relativePath: string, name: string) => {
		return localCore.renameFolder(relativePath, name);
	});

	ipcMain.handle(IPC.copyFolderInto, (_event, sourceFolder: string, destFolder: string) => {
		return localCore.copyFolderInto(sourceFolder, destFolder);
	});

	ipcMain.handle(IPC.moveFolderInto, (_event, sourceFolder: string, destFolder: string) => {
		return localCore.moveFolderInto(sourceFolder, destFolder);
	});

	ipcMain.handle(IPC.copyLibraryItems, (_event, assetIds: string[], folders: string[], move: boolean) => {
		const root = localCore.getLibraryRoot();
		return clipboardRequests.run(async () => {
			const paths = move ? [] : await libraryItemPaths(assetIds, folders);
			if (openingLibrary || localCore.getLibraryRoot() !== root) throw new Error("Library changed while copying files");
			if (!move && paths.length === 0) throw new Error("No selected files are available to copy");
			const token = await writeLibraryClipboard(assetIds, folders, move, paths);
			if (openingLibrary || localCore.getLibraryRoot() !== root) clearLibraryClipboard(token);
			return token;
		});
	});

	ipcMain.handle(IPC.isLibraryClipboardCurrent, (_event, token: string) =>
		clipboardRequests.run(async () => readLibraryClipboard()?.token === token));

	ipcMain.handle(IPC.resolvePasteConflict, (event, id: number, choice: import("@loom/core").PasteChoice, applyAll: boolean) => {
		resolvePasteConflict(event.sender.id, id, choice, applyAll);
	});

	ipcMain.handle(IPC.pasteFromClipboard, async (event, destFolder: string, targetIsSelectedFolder = false) => {
		const root = localCore.getLibraryRoot();
		const source = await clipboardRequests.run(async () => {
			const items = readLibraryClipboard();
			if (items) return { paths: await libraryItemPaths(items.assetIds, items.folders), token: items.token, move: items.move };
			const external = await readFileClipboard();
			return external && { ...external, token: null };
		});
		if (!source || openingLibrary || localCore.getLibraryRoot() !== root) return null;
		let destinationFolder = destFolder;
		// Pasting on a selected copy source creates a sibling in its containing folder.
		if (targetIsSelectedFolder === true && destFolder && !source.move) {
			const target = localCore.getFolderFilePath(destFolder);
			if (source.paths.some((path) => relative(target, path) === "")) {
				const separator = destFolder.lastIndexOf("/");
				destinationFolder = separator < 0 ? "" : destFolder.slice(0, separator);
			}
		}
		const placed = await pasteWithConflicts(event, source.paths, destinationFolder, source.move);
		if (source.move && !placed.cancelled) {
			await clipboardRequests.run(async () => {
				if (source.token) {
					clearLibraryClipboard(source.token);
					return;
				}
				try {
					const current = await readFileClipboard();
					if (current?.move && current.paths.length === source.paths.length && current.paths.every((path, index) => path === source.paths[index])) {
						clipboard.clear();
					}
				} catch {
					// The files are already in the library. A second paste skips paths that are gone.
				}
			});
		}
		return { ...placed, destinationFolder };
	});

	ipcMain.handle(IPC.placePathsInto, (event, absolutePaths: string[], destFolder: string, move: boolean) =>
		pasteWithConflicts(event, absolutePaths, destFolder, move));

	ipcMain.handle(IPC.copyLibraryPaths, (_event, assetIds: string[], folders: string[]) =>
		clipboardRequests.run(async () => {
			const lines = [...folders.map((folder) => localCore.getFolderFilePath(folder)), ...await libraryItemPaths(assetIds, [])];
			clipboard.writeText(lines.join("\n"));
		}));

	ipcMain.handle(IPC.copyAssetPath, (_event, assetId: string) =>
		clipboardRequests.run(async () => {
			const filePath = await localCore.getAssetFilePath(assetId);
			if (!filePath) throw new Error("Asset not found");
			clipboard.writeText(filePath);
		}));

	ipcMain.handle(IPC.revealAsset, async (_event, assetId: string): Promise<void> => {
		const filePath = await localCore.getAssetFilePath(assetId);
		if (!filePath) throw new Error("Asset not found");
		shell.showItemInFolder(filePath);
	});

	ipcMain.handle(IPC.copyFolderPath, (_event, relativePath: string) =>
		clipboardRequests.run(async () => {
			clipboard.writeText(localCore.getFolderFilePath(relativePath));
		}));

	ipcMain.handle(IPC.revealFolder, (_event, relativePath: string): void => {
		shell.showItemInFolder(localCore.getFolderFilePath(relativePath));
	});

	ipcMain.handle(IPC.getPropertySnapshot, () => localCore.getPropertySnapshot());
	ipcMain.handle(IPC.createProperty, (_event, name: string, type: PropertyType) => {
		return localCore.createProperty(name, type);
	});
	ipcMain.handle(
		IPC.updateProperty,
		(_event, propertyId: string, name: string, type: PropertyType) => {
			return localCore.updateProperty(propertyId, name, type);
		},
	);
	ipcMain.handle(IPC.removeProperty, (_event, propertyId: string) => {
		return localCore.removeProperty(propertyId);
	});
	ipcMain.handle(
		IPC.setAssetProperty,
		(_event, assetId: string, propertyId: string, value: PropertyValue) => {
			return localCore.setAssetProperty(assetId, propertyId, value);
		},
	);
	ipcMain.handle(IPC.removeAssetProperty, (_event, assetId: string, propertyId: string) => {
		return localCore.removeAssetProperty(assetId, propertyId);
	});
	ipcMain.handle(IPC.getAssetEnrichment, (_event, assetId: string) => {
		return localCore.getAssetEnrichment(assetId);
	});
	ipcMain.handle(IPC.getAssetRelations, (_event, assetId: string) => {
		return localCore.listAssetRelations(assetId);
	});
	ipcMain.handle(IPC.listGraphRelations, () => localCore.listGraphRelations());
	ipcMain.handle(IPC.createRelation, (_event, fromAssetId: string, toAssetId: string, type: string) => {
		return localCore.createRelation(fromAssetId, toAssetId, type);
	});
	ipcMain.handle(IPC.removeRelation, (_event, relationId: string) => localCore.removeRelation(relationId));
	ipcMain.handle(IPC.getTextEmbedStatus, (_event, assetId: string) => localCore.runLibraryTask(async (signal) => {
		const modelId = modelSettings ? (await modelSettings.load()).embedding.model.trim() : "";
		signal.throwIfAborted();
		return localCore.getTextEmbedStatus(assetId, modelId || undefined);
	}));
	ipcMain.handle(IPC.embedAsset, (_event, assetId: string, force?: boolean) => embedAssetWithSettings(assetId, undefined, { force: force === true }));
	ipcMain.handle(IPC.getImageVlmStatus, (_event, assetId: string) => localCore.runLibraryTask(async (signal) => {
		const modelId = modelSettings ? (await modelSettings.load()).vlm.model.trim() : "";
		signal.throwIfAborted();
		return localCore.getImageVlmStatus(assetId, modelId || undefined);
	}));
	ipcMain.handle(IPC.describeImage, (_event, assetId: string) => describeImageWithSettings(assetId, undefined, { force: true }));
	ipcMain.handle(IPC.getVideoVlmStatus, (_event, assetId: string) => localCore.runLibraryTask(async (signal) => {
		const modelId = modelSettings ? (await modelSettings.load()).vlm.model.trim() : "";
		signal.throwIfAborted();
		return localCore.getVideoVlmStatus(assetId, modelId || undefined);
	}));
	ipcMain.handle(IPC.describeVideo, (_event, assetId: string) => describeVideoWithSettings(assetId, undefined, { force: true }));
	ipcMain.handle(IPC.getAudioWriteupStatus, (_event, assetId: string) => localCore.runLibraryTask(async (signal) => {
		const modelId = modelSettings ? (await modelSettings.load()).audio.model.trim() : "";
		signal.throwIfAborted();
		return localCore.getAudioWriteupStatus(assetId, modelId || undefined);
	}));
	ipcMain.handle(IPC.describeAudio, (_event, assetId: string) => describeAudioWithSettings(assetId, undefined, { force: true }));
	ipcMain.handle(IPC.listSessions, () => requireChat().listSessions());
	ipcMain.handle(IPC.listLibrarySkills, () => requireChat().listLibrarySkills());
	registerSkillsIpc(() => {
		if (!skillsService) throw new Error("Skills service is not initialized");
		return skillsService;
	});
	ipcMain.handle(IPC.createSession, async () => {
		return chatRecord(await requireChat().createSession());
	});
	ipcMain.handle(IPC.compactSession, (_event, id: string) => requireChat().compactSession(id));
	ipcMain.handle(IPC.openSession, async (_event, id: string) => chatRecord(await requireChat().openSession(id)));
	ipcMain.handle(IPC.getSession, async (_event, id: string, afterEntryId?: string) => chatRecord(await requireChat().getSession(id, afterEntryId)));
	ipcMain.handle(IPC.stageComposerAssets, async (_event, id: string, assets: unknown, images?: unknown) => {
		if (typeof id !== "string" || !id.trim()) throw new Error("Session is missing");
		await stageComposerInput(id, assets, (assetId) => localCore.getAssetFilePath(assetId), images);
		return true;
	});
	ipcMain.handle(IPC.pickComposerLibraryAssets, async (event): Promise<UiSelectionDraft[]> => {
		const snapshot = await localCore.getLibrarySnapshot();
		if (!snapshot.rootPath) throw new Error("Open a library first.");
		const owner = BrowserWindow.fromWebContents(event.sender);
		const { t } = await uiCopy();
		const options = {
			title: t.menu.libraryFile,
			defaultPath: snapshot.rootPath,
			properties: ["openFile", "multiSelections"] as Array<"openFile" | "multiSelections">,
		};
		const result = owner
			? await dialog.showOpenDialog(owner, options)
			: await dialog.showOpenDialog(options);
		if (result.canceled || result.filePaths.length === 0) return [];
		return composerAssetsFromPickedFiles(snapshot.rootPath, result.filePaths, snapshot.assets);
	});
	ipcMain.handle(IPC.importComposerFiles, async (_event, filePaths: unknown): Promise<UiSelectionDraft[]> => {
		const snapshot = await localCore.getLibrarySnapshot();
		if (!snapshot.rootPath) throw new Error("Open a library first.");
		return draftsFromAssets(await localCore.importExternalFiles(composerFilePaths(filePaths)));
	});
	const importAttachments = async (paths: string[]) => draftsFromAssets(await localCore.importExternalFiles(paths));
	ipcMain.handle(IPC.attachComposerFiles, async (_event, filePaths: unknown) => {
		const { rootPath } = await localCore.getLibrarySnapshot();
		if (!rootPath) throw new Error("Open a library first.");
		return attachComposerFiles(rootPath, composerFilePaths(filePaths), importAttachments);
	});
	ipcMain.handle(IPC.pickComposerExternalFiles, async (event) => {
		const snapshot = await localCore.getLibrarySnapshot();
		if (!snapshot.rootPath) throw new Error("Open a library first.");
		const owner = BrowserWindow.fromWebContents(event.sender);
		const { t } = await uiCopy();
		const options = {
			title: t.menu.externalFile,
			properties: ["openFile", "multiSelections"] as Array<"openFile" | "multiSelections">,
		};
		const result = owner
			? await dialog.showOpenDialog(owner, options)
			: await dialog.showOpenDialog(options);
		if (result.canceled || result.filePaths.length === 0) return { assets: [], images: [] };
		return attachComposerFiles(snapshot.rootPath, result.filePaths, importAttachments);
	});
	ipcMain.handle(IPC.followUp, (_event, id: string, text: string, clientMessageId?: string) => requireChat().followUp(id, text, clientMessageId));
	ipcMain.handle(IPC.cancelFollowUp, (_event, id: string, clientMessageId: string) => requireChat().cancelFollowUp(id, clientMessageId));
	ipcMain.handle(IPC.branchBefore, async (_event, id: string, entryId: string, raw: unknown) => {
		const model = raw === undefined ? undefined : requireChatModels().validateSelection(raw);
		return chatRecord(await requireChat().branchBefore(id, entryId, model));
	});
	ipcMain.handle(IPC.setSessionModel, async (_event, id: string, raw: unknown) => {
		if (typeof id !== "string") throw new Error("Invalid conversation ID");
		const service = requireChatModels();
		const selection = service.validateSelection(raw);
		const record = await requireChat().setSessionModel(id, selection);
		await service.rememberSelection(selection);
		notifyChatSettingsChanged();
		return chatRecord(record);
	});
	ipcMain.handle(IPC.forkAfter, async (_event, id: string, entryId: string) => chatRecord(await requireChat().forkAfter(id, entryId)));
	ipcMain.handle(IPC.renameSession, (_event, root: string, id: string, title: string) => {
		if (openingLibrary || shutdownStarted || typeof root !== "string" || localCore.getLibraryRoot() !== root) throw new Error("The open library changed.");
		if (typeof id !== "string" || !/^\d+$/.test(id)) throw new Error("Invalid conversation ID");
		if (typeof title !== "string" || !title.trim()) throw new Error("Enter a session name.");
		return requireChat().setSessionName(id, title);
	});
	ipcMain.handle(IPC.archiveSession, (_event, id: string) => requireChat().archiveSession(id));
	ipcMain.handle(IPC.unarchiveSession, (_event, id: string) => requireChat().unarchiveSession(id));
	ipcMain.handle(IPC.getModelSettings, async () => {
		if (!modelSettings) throw new Error("Settings store not started");
		return modelSettings.view();
	});
	ipcMain.handle(IPC.getMcpSettings, async () => mcpSettingsView());
	ipcMain.handle(IPC.getMcpService, () => mcpService!.view());
	ipcMain.handle(IPC.saveMcpService, (_event, settings: unknown) => mcpService!.save(parseMcpServiceSettings(settings)));
	ipcMain.handle(IPC.cancelExternalTool, (_event, id: unknown) => {
		if (typeof id !== "string" || !id.startsWith("external-")) throw new Error("Invalid external request");
		return mcpService!.cancel(id);
	});
	ipcMain.handle(IPC.saveMcpSettings, async (_event, patch: McpSettingsPatch) => settingsWrites.run(async () => {
		if (!mcpSettings) throw new Error("Settings store not started");
		const configs = await mcpSettings.patch(patch);
		await reconnectMcp(configs);
		return mcpSettingsView();
	}));
	ipcMain.handle(IPC.setMcpServerLive, async (_event, draft: McpServerDraft) => settingsWrites.run(async () => {
		return setMcpServerLive(draft);
	}));
	ipcMain.handle(IPC.probeModelSlot, async (_event, draft: ModelProbeDraft) => {
		return probeModelSlot(draft);
	});
	ipcMain.handle(IPC.getAgentInstructions, async () => {
		if (!agentInstructions) throw new Error("Settings store not started");
		return agentInstructions.load();
	});
	ipcMain.handle(IPC.saveAgentInstructions, async (_event, text: unknown, root: unknown) => settingsWrites.run(async () => {
		if (!agentInstructions) throw new Error("Settings store not started");
		if (typeof text !== "string") throw new Error("Instructions must be text.");
		return saveAgentInstructions(text, typeof root === "string" ? root : undefined);
	}));
	ipcMain.handle(IPC.getGeneralSettings, async () => {
		if (!generalSettings) throw new Error("Settings store not started");
		return generalSettings.load();
	});
	ipcMain.handle(IPC.saveGeneralSettings, async (_event, raw: unknown) => settingsWrites.run(async () => {
		if (!generalSettings) throw new Error("Settings store not started");
		const previous = await generalSettings.load();
		const before = previous.language;
		const saved = await generalSettings.save(parseGeneralSettingsPatch(raw));
		if (saved.appearance !== previous.appearance) applyAppearance(saved.appearance);
		await syncWebTools().catch((error) => appLog(`Failed to sync web tools: ${logErrorText(error)}`));
		if (saved.language !== before) publishDevTraceLanguage();
		return saved;
	}));
	ipcMain.handle(IPC.getProcessSandboxNotice, async () => {
		if (!agentSandbox) throw new Error("Settings store not started");
		return agentSandbox.pendingNotice();
	});
	ipcMain.handle(IPC.acknowledgeProcessSandboxNotice, async (_event, id: unknown) => {
		if (!agentSandbox) throw new Error("Settings store not started");
		if (typeof id !== "string") throw new Error("Sandbox notice ID must be text.");
		await agentSandbox.acknowledgeNotice(id);
	});
	ipcMain.handle(IPC.getAgentSandbox, async () => {
		if (!agentSandbox) throw new Error("Settings store not started");
		return agentSandbox.load();
	});
	ipcMain.handle(IPC.saveAgentSandbox, async (_event, enabled: unknown) => settingsWrites.run(async () => {
		if (!agentSandbox) throw new Error("Settings store not started");
		if (typeof enabled !== "boolean") throw new Error("Sandbox setting must be on or off.");
		const saved = await agentSandbox.save(enabled);
		await applyProcessSandbox();
		return saved;
	}));
	ipcMain.handle(IPC.setUiSelection, (_event, raw: unknown) => {
		setUiSelection(parseUiSelectionDraft(raw));
	});
	ipcMain.handle(IPC.getAgentPermission, (): string => requireChat().getPermissionLevel());
	ipcMain.handle(IPC.setAgentPermission, async (_event, raw: unknown) => settingsWrites.run(async () => {
		if (!agentPermission) throw new Error("Permission store not started");
		const level = await agentPermission.save(parseAgentPermissionLevel(raw));
		requireChat().setPermissionLevel(level);
		await applyProcessSandbox();
		return level;
	}));
	ipcMain.handle(IPC.getCommandAllows, () => {
		if (!commandAllows) throw new Error("Permission store not started");
		return commandAllows.view();
	});
	ipcMain.handle(IPC.resolveToolGate, async (_event, toolCallId: unknown, decision: unknown) => {
		if (typeof toolCallId !== "string" || !toolCallId.trim()) throw new Error("Tool call is missing");
		if (decision !== "approve" && decision !== "reject" && decision !== "approve_always") throw new Error("Tool decision is invalid");
		if (decision === "approve_always") {
			if (!commandAllows) throw new Error("Permission store not started");
			const allow = requireChat().pendingCommandAllow(toolCallId);
			if (!allow) throw new Error("This command cannot be remembered.");
			const view = await commandAllows.add(allow);
			requireChat().setCommandAllows(view.allows);
			const resolved = requireChat().resolveToolGate(toolCallId, "approve");
			notifyCommandAllows(view);
			return resolved;
		}
		return requireChat().resolveToolGate(toolCallId, decision);
	});
	ipcMain.handle(IPC.previewImageGrade, async (_event, assetId: unknown, grade: unknown, lut: unknown, force: unknown) => {
		if (typeof assetId !== "string" || !assetId.trim()) throw new Error("Asset is missing");
		gradePreview?.abort();
		const controller = new AbortController();
		gradePreview = controller;
		try {
			return await localCore.previewImageGrade(
				assetId,
				grade,
				typeof lut === "string" && lut.trim() ? lut : undefined,
				force === true,
				controller.signal,
			);
		} catch (error) {
			if (controller.signal.aborted || (error instanceof Error && error.name === "AbortError")) return null;
			throw error;
		}
	});
	ipcMain.handle(IPC.saveImageGrade, (_event, assetId: unknown, grade: unknown, lut: unknown, output: unknown) =>
		saveAssetGrade(assetId, grade, lut, output, false));
	ipcMain.handle(IPC.getVideoGradeInfo, async (_event, assetId: unknown) => {
		if (typeof assetId !== "string" || !assetId.trim()) throw new Error("Asset is missing");
		return localCore.getVideoGradeInfo(assetId);
	});
	ipcMain.handle(IPC.previewVideoGrade, async (_event, assetId: unknown, timeSeconds: unknown, grade: unknown, lut: unknown, force: unknown) => {
		if (typeof assetId !== "string" || !assetId.trim()) throw new Error("Asset is missing");
		if (typeof timeSeconds !== "number" || !Number.isFinite(timeSeconds)) throw new Error("Time is missing");
		gradePreview?.abort();
		const controller = new AbortController();
		gradePreview = controller;
		try {
			return await localCore.previewVideoGrade(
				assetId,
				timeSeconds,
				grade,
				typeof lut === "string" && lut.trim() ? lut : undefined,
				force === true,
				controller.signal,
			);
		} catch (error) {
			if (controller.signal.aborted || (error instanceof Error && error.name === "AbortError")) return null;
			throw error;
		}
	});
	ipcMain.handle(IPC.saveVideoGrade, (_event, assetId: unknown, grade: unknown, lut: unknown, output: unknown) =>
		saveAssetGrade(assetId, grade, lut, output, true));
	ipcMain.handle(IPC.pickGradeOutput, async (event, assetId: unknown) => {
		if (typeof assetId !== "string" || !assetId.trim()) throw new Error("Asset is missing");
		const snapshot = await localCore.getLibrarySnapshot();
		if (!snapshot.rootPath) throw new Error("Open a library first.");
		const source = await localCore.getAsset(assetId);
		if (!source) throw new Error("Asset not found");
		const video = isGradeableVideo(source.relativePath);
		const suggested = freeGradeSibling(snapshot.rootPath, source.relativePath, video);
		const owner = BrowserWindow.fromWebContents(event.sender);
		const { t } = await uiCopy();
		const options = {
			title: t.grade.saveAs,
			defaultPath: join(snapshot.rootPath, ...suggested.split("/")),
			buttonLabel: t.common.save,
			filters: video ? videoGradeSaveFilters() : gradeSaveFilters(extname(suggested).slice(1)),
			properties: ["createDirectory", "showOverwriteConfirmation"] as Array<"createDirectory" | "showOverwriteConfirmation">,
		};
		const result = owner ? await dialog.showSaveDialog(owner, options) : await dialog.showSaveDialog(options);
		if (result.canceled || !result.filePath) return null;
		return gradeOutputPath(result.filePath, source.relativePath, video);
	});
	ipcMain.handle(IPC.pickGradeLut, async (event) => {
		const snapshot = await localCore.getLibrarySnapshot();
		if (!snapshot.rootPath) throw new Error("Open a library first.");
		const owner = BrowserWindow.fromWebContents(event.sender);
		const { t } = await uiCopy();
		const options = {
			title: t.grade.importLut,
			filters: [{ name: "3D LUT", extensions: ["cube"] }],
			properties: ["openFile"] as Array<"openFile">,
		};
		const result = owner ? await dialog.showOpenDialog(owner, options) : await dialog.showOpenDialog(options);
		if (result.canceled || result.filePaths.length === 0) return null;
		return localCore.importGradeLut(result.filePaths[0]);
	});

	ipcMain.handle(IPC.saveModelSettings, async (_event, draft: ModelSettingsPatch) => settingsWrites.run(async () => {
		if (!modelSettings) throw new Error("Settings store not started");
		const file = await modelSettings.update(draft);
		return settingsView(file);
	}));

	ipcMain.handle(IPC.deleteSession, (_event, id: string) => requireChat().deleteSession(id));

	ipcMain.handle(IPC.trashAsset, async (event, assetId: string): Promise<boolean> => {
		const filePath = await localCore.getAssetFilePath(assetId);
		if (!filePath) throw new Error("Asset not found");
		if (!event.sender.isDestroyed()) event.sender.send(IPC.trashStarted);

		await shell.trashItem(filePath);
		await localCore.forgetAsset(assetId);
		return true;
	});

	ipcMain.handle(IPC.trashFolder, async (event, relativePath: string): Promise<boolean> => {
		if (!relativePath) throw new Error("Cannot trash the library root");
		const folderPath = localCore.getFolderFilePath(relativePath);
		if (!event.sender.isDestroyed()) event.sender.send(IPC.trashStarted);

		await shell.trashItem(folderPath);
		await localCore.forgetFolder(relativePath);
		return true;
	});

	ipcMain.handle(IPC.trashLibraryItems, async (event, assetIds: string[], folders: string[]): Promise<boolean> => {
		const count = assetIds.length + folders.length;
		if (count === 0) return false;
		if (!event.sender.isDestroyed()) event.sender.send(IPC.trashStarted);
		for (const relativePath of folders) {
			await shell.trashItem(localCore.getFolderFilePath(relativePath));
			await localCore.forgetFolder(relativePath);
		}
		for (const assetId of assetIds) {
			const filePath = await localCore.getAssetFilePath(assetId);
			if (!filePath) continue;
			await shell.trashItem(filePath);
			await localCore.forgetAsset(assetId);
		}
		return true;
	});

	localCore.subscribeLibrary((change: LibraryChange) => {
		if (change.type === "reset") clearLibraryClipboard();
		if (openingLibrary) pendingLibraryChanges.push(change);
		else sendLibraryChange(change);
	});
	requireChat().subscribeSessions((sessions) => {
		for (const window of BrowserWindow.getAllWindows()) {
			if (!window.isDestroyed()) window.webContents.send(IPC.sessionsChanged, sessions);
		}
	});
}

app
	.whenReady()
	.then(async () => {
		const logDirectory = appLogDirectory();
		writeAppLog = (message) => appendAppLog(logDirectory, message);
		setStorageRecoveryLogger((message) => appLog(message));
		process.on("uncaughtException", (error) => appLog(`uncaught exception: ${logErrorText(error)}`));
		process.on("unhandledRejection", (reason) => appLog(`unhandled rejection: ${logErrorText(reason)}`));
		logMediaBinaries();
		void sweepStaleTemp();
		applyAppIcon();
		// Development convenience: keep provider secrets in the workspace root.
		// Production will source credentials from settings/keychain instead.
		if (!app.isPackaged) {
			const envFile = resolve(app.getAppPath(), "../../.env");
			if (existsSync(envFile)) process.loadEnvFile(envFile);
		}

		const configDir = loomConfigDir(process.env.LOOM_E2E === "1", app.getPath("userData"));
		if (process.env.LOOM_E2E !== "1") {
			const moved = await migrateLoomHome(app.getPath("userData"), configDir);
			if (moved.length > 0) appLog(`Moved settings to ${configDir}: ${moved.join(", ")}`);
		}
		const configFile = (name: string) => join(configDir, name);
		modelSettings = new ModelSettingsStore(configFile("model-settings.json"), electronSecretCipher);
		await modelSettings.protect().then((rewritten) => { if (rewritten) appLog("Encrypted the model API keys that were stored in plain text."); }, (error) => appLog(`Could not encrypt stored model API keys: ${logErrorText(error)}`));
		const chatStores = createChatStorage(configDir);
		const deviceId = new DeviceIdStore(configFile("device-id.json"));
		chatModels = new ChatModelService(chatStores, { deviceId: () => deviceId.get(), withIdleProviders: (ids, operation) => requireChat().withIdleChatProviders(ids, operation) });
		chat = new ChatService({ ...AGENT_OPTIONS, userSkillsDir: configFile("skills"), models: chatModels.models, chatDefault: () => requireChatModels().selectionForNewSession(), composer: {
			getSelection: getUiSelection,
			takeImages: takeComposerImages,
			takeAssets: takeLiveComposerAssets,
		} }, (usage) => { void agentStats?.record(usage); });
		skillsService = new SkillsService({
			userSkillsDir: configFile("skills"),
			getLibraryRoot: () => localCore.getLibraryRoot(),
			trashItem: (targetPath) => shell.trashItem(targetPath),
			openPath: (targetPath) => shell.openPath(targetPath),
			showItemInFolder: (targetPath) => shell.showItemInFolder(targetPath),
		});
		await chatModels.initialize(process.env);
		chatModels.onSecrets((values) => requireChat().setChatSecrets(values));
		agentStats = new AgentStatsStore(configFile("agent-stats.json"));
		lastLibrary = new LastLibraryStore(configFile("last-library.json"));
		generalSettings = new GeneralSettingsStore(configFile("general.json"));
		agentPermission = new AgentPermissionStore(configFile("agent-permission.json"));
		commandAllows = new CommandAllowStore();
		requireChat().setPermissionLevel(await agentPermission.load());
		agentInstructions = new AgentInstructionsStore(configFile("AGENTS.md"));
		agentSandbox = new AgentSandboxStore(configFile("agent-sandbox.json"));
		setProcessSandboxFailureHandler(async (reason) => {
			const store = agentSandbox!;
			let message = reason.message;
			try {
				// Retain the notice before broadcasting: restore/recovery may run
				// before any window exists or its renderer has subscribed.
				await store.recordFailure(message);
			} catch (error) {
				message += ` Settings could not be saved: ${error instanceof Error ? error.message : String(error)}`;
			}
			appLog(`Windows sandbox disabled: ${message}`);
			const notice = await store.pendingNotice();
			notifySettingsChanged();
			if (notice) for (const window of BrowserWindow.getAllWindows()) {
				if (!window.isDestroyed()) window.webContents.send(IPC.processSandboxDisabled, { ...notice, reason: message });
			}
		});
		await applyProcessSandbox();
		mcpSettings = new McpSettingsStore(mcpConfigPath());
		mcpHost = new McpHost();
		mcpService = new McpServiceController(new McpServiceStore(configFile("mcp-service.json"), electronSecretCipher), {
			executor: toolExecutor,
			bindLibrary: async () => {
				if (openingLibrary || shutdownStarted) throw new Error("Library is changing or closing");
				const library = localCore.bindLibraryTasks();
				return library.run(async () => { const { rootPath } = await localCore.getLibrarySnapshot(); if (!rootPath) throw new Error("Open a library first"); return { library, root: rootPath }; });
			},
		}, (view) => { for (const window of BrowserWindow.getAllWindows()) if (!window.isDestroyed()) window.webContents.send(IPC.mcpServiceChanged, view); });
		await mcpService.initialize();
		cloudBackup = new CloudBackupController(new CloudConfigStore(configFile("cloud-backup.json"), electronSecretCipher), {
			updateCurrent: async (signal, action) => {
				let snapshot: BackupSnapshot | undefined, installation: PullInstallation | undefined;
				let root: string | undefined, failure: unknown;
				try {
					try {
						await applyOpenedLibrary(undefined, async (rootPath) => {
							root = rootPath;
							try { signal.throwIfAborted(); await localCore.close(); snapshot = await captureSnapshot(rootPath, signal); installation = await action(snapshot); }
							catch (error) { failure = error; await recoverPull(rootPath); }
							return installation?.changedContentPaths;
						});
					} catch (error) {
						if (installation) {
							await requireChat().close(); await localCore.close();
							await installation.rollback();
							await applyOpenedLibrary(root, async () => {});
						}
						throw error;
					}
					await installation?.finish();
					if (failure) throw failure;
				} finally { if (snapshot) await rm(snapshot.temporary, { recursive: true, force: true, maxRetries: 3 }); }
			},
			capture: async (signal) => {
				let snapshot: BackupSnapshot | undefined;
				let failure: unknown;
				try {
					await applyOpenedLibrary(undefined, async (rootPath) => {
						try { signal.throwIfAborted(); await localCore.close(); snapshot = await captureSnapshot(rootPath, signal); }
						catch (error) { failure = error; }
					});
					if (failure) throw failure;
					return snapshot!;
				} catch (error) {
					if (snapshot) await rm(snapshot.temporary, { recursive: true, force: true });
					throw error;
				}
			},
			pickRestoreParent: async () => {
				const result = await dialog.showOpenDialog({ properties: ["openDirectory", "createDirectory"] });
				if (result.canceled || !result.filePaths[0]) return undefined;
				const parent = await realpath(result.filePaths[0]);
				const { rootPath } = await localCore.getLibrarySnapshot();
				if (rootPath) {
					const inside = relative(await realpath(rootPath), parent);
					if (!inside || (inside !== ".." && !inside.startsWith(`..${sep}`) && !isAbsolute(inside))) throw new Error("Choose a restore location outside the open library");
				}
				return parent;
			},
			openRestored: async (path) => { await applyOpenedLibrary(path); },
		}, publishCloudBackup, createObjectStore, configFile("cloud-backup-state.json"));
		registerCloudBackupIpc(cloudBackup);
		requireChat().setTracePublisher(publishDevTrace, hasDevTraceSubscriber);
		registerDevTraceIpc(join(import.meta.dirname, "../preload/dev-trace.mjs"), {
			listTraces: (limit, before) => requireChat().listTraces(limit, before),
			getTrace: (id) => requireChat().getTrace(id),
			listConversations: (before) => requireChat().listTraceConversations(before),
			getConversation: (id, before) => requireChat().getTraceConversation(id, before),
			listMetrics: () => requireChat().listTraceMetrics(),
			agentStats: async () => {
				if (!agentStats) throw new Error("Settings store not started");
				return agentStats.view();
			},
			resetAgentStats: async () => {
				if (!agentStats) throw new Error("Settings store not started");
				return agentStats.reset();
			},
			language: async () => generalSettings ? (await generalSettings.load()).language : "system",
		});
		agentServer = await startAgentServer(requireChat(), process.env.ELECTRON_RENDERER_URL);
		registerAssetProtocol();
		registerIpc();
		registerChatIpc();
		await restoreLastLibrary();
		applyAppearance((await generalSettings.load()).appearance);
		watchSystemTheme();
		createWindow();
		void attachConfiguredMcp().finally(() => syncWebTools().catch((error) => appLog(`Failed to sync web tools: ${logErrorText(error)}`)));

		app.on("activate", () => {
			const hasMain = BrowserWindow.getAllWindows().some((window) => window.getTitle() !== "Traces");
			if (!hasMain) createWindow();
		});
	})
	.catch((error) => {
		appLog(`Failed to start Loom: ${logErrorText(error)}`);
		console.error("Failed to start Loom", error);
		app.quit();
	});

app.on("window-all-closed", () => {
	if (process.platform !== "darwin") app.quit();
});

app.on("will-quit", (event) => {
	if (process.env.LOOM_E2E === "1") return;
	if (shutdownStarted) return;
	event.preventDefault();
	shutdownStarted = true;

	const server = agentServer;
	agentServer = null;
	const host = mcpHost;
	mcpHost = null;
	void Promise.resolve(cloudBackup?.close()).then(() => mcpService?.close()).then(() => localCore.stopLibraryTasks()).then(() => libraryTransition).then(() => Promise.allSettled([
		server?.close() ?? Promise.resolve(),
		requireChat().close(),
	])).then(() => Promise.allSettled([
		localCore.close(),
		host?.close() ?? Promise.resolve(),
	])).finally(() => {
		app.quit();
	});
});

async function takeLiveComposerAssets(sessionId: string) {
	const chips = await takeComposerAssets(sessionId);
	if (chips.length === 0) return chips;
	const snapshot = await localCore.getLibrarySnapshot();
	return composerAssetsAtSend(chips, snapshot.assets);
}

async function embedAssetWithSettings(assetId: string, signal?: AbortSignal, options?: EmbedOptions) {
	if (openingLibrary || shutdownStarted) throw new Error("Library is changing or closing");
	return localCore.runLibraryTask(async (jobSignal) => {
		const provider = await embeddingProviderFromSettings();
		if (!provider) throw new Error("Enable the Embedding slot in Settings first.");
		jobSignal.throwIfAborted();
		return localCore.embedTextAsset(assetId, provider, jobSignal, options);
	}, signal);
}

async function embeddingProviderFromSettings(): Promise<EmbeddingProvider | undefined> {
	if (!modelSettings) throw new Error("Settings store not started");
	const slot = (await modelSettings.load()).embedding;
	if (!slot.enabled || !slot.requestUrl.trim() || !slot.model.trim()) return undefined;
	return createHttpEmbeddingProvider(slot);
}

async function rerankProviderFromSettings(): Promise<RerankProvider | undefined> {
	if (!modelSettings) throw new Error("Settings store not started");
	const slot = (await modelSettings.load()).rerank;
	if (!slot.enabled || !slot.requestUrl.trim() || !slot.model.trim()) return undefined;
	return createHttpRerankProvider(slot);
}

async function applyOpenedLibrary(rootPath: string | undefined, beforeOpen?: (rootPath: string) => Promise<ReadonlySet<string> | void>): Promise<LibrarySnapshot> {
	if (shutdownStarted) throw new Error("App is shutting down");
	const previous = libraryTransition;
	let releaseTransition!: () => void;
	libraryTransition = new Promise<void>((resolve) => { releaseTransition = resolve; });
	await previous;
	openingLibrary = true;
	try {
		if (shutdownStarted) throw new Error("App is shutting down");
		// Backup resolves the current root on the transition line, after any earlier open request.
		if (rootPath === undefined) {
			rootPath = (await localCore.getLibrarySnapshot()).rootPath ?? undefined;
			if (!rootPath) throw new Error("Open a library before creating a backup");
		}
		await mcpService?.invalidate();
		// Cancel Core jobs before awaiting tool shutdown, while storage still belongs to the old root.
		await localCore.stopLibraryTasks();
		await requireChat().close();
		const changedContentPaths = await beforeOpen?.(rootPath);
		if (!beforeOpen) {
			const recovered = await recoverPull(rootPath);
			if (recovered) appLog(`Interrupted cloud update recovered; installed files retained at ${recovered}`);
		}
		const snapshot = await localCore.openLibrary(rootPath, changedContentPaths ?? undefined);
		await cloudBackup?.openLibrary(snapshot.rootPath);
		if (snapshot.rootPath) {
			await bindAgentInstructions(snapshot.rootPath);
			requireChat().setSystemPrompt(systemPromptForLibrary(snapshot.rootPath));
			await requireChat().openLibrary(snapshot.rootPath);
			await lastLibrary?.remember(snapshot.rootPath);
			await bindCommandAllows(snapshot.rootPath);
		} else {
			await bindAgentInstructions(null);
			await bindCommandAllows(null);
		}
		setUiSelection(null);
		return snapshot;
	} catch (error) {
		appLog(`Failed to open library: ${logErrorText(error)}`);
		await requireChat().close();
		await bindAgentInstructions(null);
		await bindCommandAllows(null);
		throw error;
	} finally {
		const vecNote = localCore.sqliteVecNote();
		if (vecNote) appLog(vecNote);
		openingLibrary = false;
		const reset = pendingLibraryChanges.findLastIndex((change) => change.type === "reset");
		const changes = reset < 0 ? [] : pendingLibraryChanges.slice(reset);
		pendingLibraryChanges = [];
		releaseTransition();
		for (const change of changes) sendLibraryChange(change);
	}
}

async function restoreLastLibrary(): Promise<void> {
	const rootPath = await lastLibrary?.load();
	if (rootPath) {
		try { const recovered = await recoverPull(rootPath); if (recovered) appLog(`Interrupted cloud update recovered; installed files retained at ${recovered}`); }
		catch (error) { appLog(`Cloud update recovery failed: ${logErrorText(error)}`); return; }
	}
	if (generalSettings && !(await generalSettings.load()).reopenLastLibrary) return;
	if (!rootPath || !(await lastLibraryStillOpenable(rootPath))) return;
	try {
		await applyOpenedLibrary(rootPath);
	} catch (error) {
		console.error("Failed to reopen last library", error);
	}
}

async function describeImageWithSettings(assetId: string, signal?: AbortSignal, options?: DescribeOptions) {
	if (openingLibrary || shutdownStarted) throw new Error("Library is changing or closing");
	return localCore.runLibraryTask(async (jobSignal) => {
		if (!modelSettings) throw new Error("Settings store not started");
		const slot = (await modelSettings.load()).vlm;
		if (!slot.enabled || !slot.requestUrl.trim() || !slot.model.trim()) {
			throw new Error("Enable the VLM slot in Settings first.");
		}
		jobSignal.throwIfAborted();
		return localCore.describeImageAsset(assetId, createHttpVlmProvider(slot), jobSignal, options);
	}, signal);
}

async function describeVideoWithSettings(assetId: string, signal?: AbortSignal, options?: DescribeOptions) {
	if (openingLibrary || shutdownStarted) throw new Error("Library is changing or closing");
	return localCore.runLibraryTask(async (jobSignal) => {
		if (!modelSettings) throw new Error("Settings store not started");
		const slot = (await modelSettings.load()).vlm;
		if (!slot.enabled || !slot.requestUrl.trim() || !slot.model.trim()) {
			throw new Error("Enable the VLM slot in Settings first.");
		}
		jobSignal.throwIfAborted();
		return localCore.describeVideoAsset(assetId, createHttpVideoVlmProvider(slot), jobSignal, options);
	}, signal);
}

async function describeAudioWithSettings(assetId: string, signal?: AbortSignal, options?: DescribeOptions) {
	if (openingLibrary || shutdownStarted) throw new Error("Library is changing or closing");
	return localCore.runLibraryTask(async (jobSignal) => {
		if (!modelSettings) throw new Error("Settings store not started");
		const slot = (await modelSettings.load()).audio;
		if (!slot.enabled || !slot.requestUrl.trim() || !slot.model.trim()) {
			throw new Error("Enable the Audio slot in Settings first.");
		}
		jobSignal.throwIfAborted();
		return localCore.describeAudioAsset(assetId, createHttpAudioProvider(slot), jobSignal, options);
	}, signal);
}

async function setMcpServerLive(draft: McpServerDraft) {
	if (!mcpHost) throw new Error("MCP host not started");
	const id = draft.id.trim();
	if (!id) return { id: "", tools: [], error: "Each MCP server needs an id" };
	if (!draft.enabled) {
		await mcpHost.dropServer(id);
		await syncAgentTools();
		return { id, tools: [] };
	}
	try {
		const status = await mcpHost.upsertServer({ ...configFromDraft(draft), enabled: true });
		await syncAgentTools();
		return status;
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		return { id, tools: [], error: message };
	}
}

/** Replace registry tools without reopening the library or interrupting durable work. */
async function syncAgentTools(): Promise<void> {
	await requireChat().setTools([...BUILTIN_TOOLS, ...(await webTools.tools()), ...(mcpHost?.allTools() ?? [])]);
}

const webTools = new WebToolsService({
	enabled: async () => generalSettings ? (await generalSettings.load()).webTools : false,
	apiKey: (chatProviderId, signal) => requireChatModels().providerApiKey(chatProviderId, signal),
});

/** Re-register tools only when the web vendor just appeared, changed, or went away, so unrelated edits keep the prompt cache. */
async function syncWebTools(): Promise<void> {
	if (await webTools.changed()) await syncAgentTools();
}

function mcpConfigPath(): string {
	return process.env.LOOM_MCP_CONFIG?.trim() || join(loomConfigDir(process.env.LOOM_E2E === "1", app.getPath("userData")), "mcp.json");
}

async function mcpSettingsView() {
	if (!mcpSettings) throw new Error("Settings store not started");
	return {
		path: mcpSettings.path(),
		servers: await mcpSettings.drafts(),
		status: mcpHost?.lastStatus() ?? [],
	};
}

async function reconnectMcp(
	configs: Awaited<ReturnType<McpSettingsStore["load"]>>,
): Promise<void> {
	const previous = mcpHost;
	mcpHost = new McpHost();
	await mcpHost.connect(configs);
	if (shutdownStarted || !mcpHost) return;
	await syncAgentTools();
	if (previous) await previous.close();
}

async function bindAgentInstructions(root: string | null): Promise<void> {
	if (!agentInstructions) return;
	const text = await agentInstructions.bind(root);
	await requireChat().setInstructions(text);
	notifySettingsChanged();
}

async function saveAgentInstructions(text: string, root?: string): Promise<string> {
	if (!agentInstructions) throw new Error("Settings store not started");
	const target = root ?? agentInstructions.currentRoot;
	const saved = await agentInstructions.save(text, target);
	if (target === agentInstructions.currentRoot) await requireChat().setInstructions(saved);
	return saved;
}

async function bindCommandAllows(root: string | null): Promise<void> {
	if (!commandAllows) return;
	const view = await commandAllows.bind(root);
	requireChat().setCommandAllows(view.allows);
	notifyCommandAllows(view);
}

function notifyCommandAllows(view: CommandAllowView): void {
	for (const window of BrowserWindow.getAllWindows()) {
		if (!window.isDestroyed()) window.webContents.send(IPC.commandAllowsChanged, view);
	}
}

function notifySettingsChanged(): void {
	for (const window of BrowserWindow.getAllWindows()) {
		if (!window.isDestroyed()) window.webContents.send(IPC.settingsChanged);
	}
}

async function readPublicSettings(chatProvider?: string): Promise<PublicSettings> {
	if (!modelSettings || !mcpSettings || !agentSandbox || !agentInstructions || !generalSettings) throw new Error("Settings store not started");
	const [models, servers, sandbox, instructions, general, chat] = await Promise.all([
		modelSettings.load(),
		mcpSettings.drafts(),
		agentSandbox.load(),
		agentInstructions.load(),
		generalSettings.load(),
		publicChatSettings(requireChatModels(), chatProvider),
	]);
	const slots = {} as PublicSettings["models"];
	for (const id of Object.keys(models) as Array<keyof typeof models>) slots[id] = publicModelSlot(models[id]);
	return { language: general.language, chat, models: slots, sandbox, instructions, mcp: servers.map(publicMcpServer) };
}

async function applySettingsPatch(patch: SettingsPatch): Promise<{ notes: string[]; settings: PublicSettings }> {
	return settingsWrites.run(async () => {
		if (!modelSettings || !mcpSettings || !agentSandbox || !agentInstructions) throw new Error("Settings store not started");
		const notes: string[] = [];
		if (patch.language !== undefined) {
			if (!generalSettings) throw new Error("Settings store not started");
			await generalSettings.save({ language: patch.language });
			notes.push("Interface language saved.");
			notifySettingsChanged();
		}
		if (patch.chat) {
			const service = requireChatModels();
			try { notes.push(...await applyChatSettingsPatch(service, patch.chat)); }
			finally {
				notifyChatSettingsChanged();
			}
		}
		if (patch.models) {
			const before = await modelSettings.load();
			const file = await modelSettings.update(patch.models);
			notes.push(...modelChangeNotes(before, file));
		}
		if (patch.sandbox !== undefined) {
			await agentSandbox.save(patch.sandbox);
			await applyProcessSandbox();
			notes.push(patch.sandbox ? "Process sandbox is on. The next command uses it." : "Process sandbox is off. The next command runs directly.");
		}
		if (patch.instructions !== undefined) {
			await saveAgentInstructions(patch.instructions);
			notes.push("Instructions saved for this library. This reply keeps the text it started with. The next message appends the new text.");
		}
		if (patch.mcp) {
			const configs = await mcpSettings.update((current) => mergeMcpServers(current, patch.mcp!));
			await reconnectMcp(configs);
			notes.push("MCP servers saved and reconnected.");
		}
		notifySettingsChanged();
		return { notes, settings: await readPublicSettings() };
	});
}

async function saveAssetGrade(assetId: unknown, grade: unknown, lut: unknown, output: unknown, video: boolean) {
	if (typeof assetId !== "string" || !assetId.trim()) throw new Error("Asset is missing");
	if (output !== undefined && (typeof output !== "string" || !output.trim())) throw new Error("Output path is missing");
	return localCore.runLibraryTask(async (signal) => {
		const source = await localCore.getAsset(assetId);
		if (!source) throw new Error("Asset not found");
		const args = {
			path: source.relativePath,
			grade,
			lut: typeof lut === "string" && lut.trim() ? lut : undefined,
			output: output === undefined ? undefined : await gradeOutputPath(output, source.relativePath, video),
			overwriteOriginal: output === undefined,
		};
		const result = video ? await localCore.gradeVideo(args, signal) : await localCore.gradeImage(args, signal);
		if (result.sourceAssetId && result.sourceAssetId !== result.assetId) {
			await localCore.createRelation(result.assetId, result.sourceAssetId, "derived from");
		}
		return { assetId: result.assetId, path: result.output };
	});
}

async function gradeOutputPath(input: string, sourceRelativePath: string, video: boolean): Promise<string> {
	const snapshot = await localCore.getLibrarySnapshot();
	if (!snapshot.rootPath) throw new Error("Open a library first.");
	const { t } = await uiCopy();
	let absolute = isAbsolute(input) ? input : resolve(snapshot.rootPath, ...input.replaceAll("\\", "/").split("/"));
	if (!extname(absolute)) {
		absolute += extname(video ? gradeVideoSiblingRelative(sourceRelativePath) : gradeSiblingRelative(sourceRelativePath));
	}
	const relativePath = containedLibraryPath(snapshot.rootPath, absolute);
	if (!relativePath) throw new Error(t.grade.saveOutside);
	if (video ? !isGradeVideoExportPath(relativePath) : !isGradeExportPath(relativePath)) {
		throw new Error(video ? t.grade.saveVideoType : t.grade.saveType);
	}
	if (relativePath === sourceRelativePath) throw new Error(t.grade.saveOriginal);
	await assertNotSourceFile(snapshot.rootPath, relativePath, sourceRelativePath, t.grade.saveOriginal);
	return relativePath;
}

async function assertNotSourceFile(root: string, relativePath: string, sourceRelativePath: string, message: string): Promise<void> {
	try {
		const [chosen, source] = await Promise.all([
			stat(join(root, ...relativePath.split("/"))),
			stat(join(root, ...sourceRelativePath.split("/"))),
		]);
		if (chosen.ino === source.ino && chosen.dev === source.dev) throw new Error(message);
	} catch (error) {
		if (error instanceof Error && error.message === message) throw error;
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
	}
}

function freeGradeSibling(root: string, sourceRelativePath: string, video = false): string {
	for (let copy = 1; copy < 1000; copy += 1) {
		const relativePath = video ? gradeVideoSiblingRelative(sourceRelativePath, copy) : gradeSiblingRelative(sourceRelativePath, copy);
		if (!existsSync(join(root, ...relativePath.split("/")))) return relativePath;
	}
	return gradeSiblingRelative(sourceRelativePath, 999);
}

function containedLibraryPath(root: string, absolutePath: string): string | null {
	const value = relative(root, resolve(absolutePath));
	if (value === "" || value === ".." || value.startsWith(`..${sep}`) || isAbsolute(value)) return null;
	const posix = value.split(sep).join("/");
	if (posix === ".loom" || posix.startsWith(".loom/") || basename(posix) === ".DS_Store") {
		return null;
	}
	return posix;
}

function videoGradeSaveFilters(): Array<{ name: string; extensions: string[] }> {
	return [
		{ name: "MP4", extensions: ["mp4", "m4v"] },
		{ name: "QuickTime", extensions: ["mov"] },
		{ name: "Matroska", extensions: ["mkv"] },
	];
}

function gradeSaveFilters(extension: string): Array<{ name: string; extensions: string[] }> {
	const filters = [
		{ name: "PNG", extensions: ["png"] },
		{ name: "JPEG", extensions: ["jpg", "jpeg"] },
		{ name: "WebP", extensions: ["webp"] },
		{ name: "TIFF", extensions: ["tiff", "tif"] },
		{ name: "BMP", extensions: ["bmp"] },
	];
	const index = filters.findIndex((filter) => filter.extensions.includes(extension.toLowerCase()));
	if (index <= 0) return filters;
	return [filters[index], ...filters.slice(0, index), ...filters.slice(index + 1)];
}

async function attachConfiguredMcp(): Promise<void> {
	if (!mcpSettings) return;
	try {
		await reconnectMcp(await mcpSettings.load());
	} catch (error) {
		console.error("Failed to read MCP config", error);
		await syncAgentTools();
	}
}


