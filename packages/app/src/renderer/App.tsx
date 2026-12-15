import { isImeComposing } from "./components/ime-composition.ts";
import { DetailRequestScope } from "./details/request-scope.ts";
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import type {
	Asset,
	AssetEnrichment,
	AssetPropertyValue,
	AssetRelation,
	AssetRelationsResult,
	LibraryChange,
	LibrarySnapshot,
	PropertyDefinition,
	PropertyType,
	PropertyValue,
	SourceLineRange,
	TextEmbedStatus,
	ImageVlmStatus,
	VideoVlmStatus,
	AudioWriteupStatus,
} from "@loom/core";
import type { ProcessSandboxNotice } from "../shared/agent-sandbox.ts";
import type { AgentEndpoint } from "../shared/ipc.ts";
import { isCanvasFile } from "../shared/canvas.ts";
import { isMarkdownFile } from "../shared/markdown-file.ts";
import { supportsSourceLineReferences } from "../shared/text-file.ts";
import { useLocale } from "./locale.tsx";
import { useConfirmation } from "./components/confirm-dialog.tsx";
import { usePasteConflicts } from "./library/use-paste-conflicts.ts";
import { useChatTooltips } from "./chat/use-chat-tooltips.ts";
import type { ComposerReference } from "@loom/agent";
import { isGradeableImage, isGradeableVideo } from "@loom/core/grade";
import { sortAssets } from "./assets/asset-utils.ts";
import { canDropLibraryItem, draggedAssetIds, endLibraryDrag, hasLibraryDrag, readLibraryDrag, type LibraryDrag } from "./assets/asset-drag.ts";
import { usePanelLayout } from "./layout/use-panel-layout.ts";
import { useResizableLayout } from "./layout/use-resizable-layout.ts";
import { PanelWorkspace, PanelsToggle, type PanelView } from "./layout/work-panel.tsx";
import {
	ancestorFolders,
	assetKey,
	boxSelect,
	clearAssetSelection,
	contextSelection,
	cursorsForKeys,
	emptyTreeSelection,
	extendSelection,
	folderKey,
	isExtendKey,
	isLibraryRenameKey,
	isLibraryTrashKey,
	isTreeNavKey,
	parentFolder,
	pointerSelect,
	remapFolderPath,
	remapFolderSelection,
	remapFolderSet,
	rootLibraryItems,
	selectVisible,
	singleSelection,
	treeMotion,
	withoutFolder,
	withoutKey,
	type FileDisplay,
	type PointerMode,
	type TreeRow,
	type TreeSelection,
} from "./library/tree-nav.ts";
import { uiPlatform } from "../shared/locale.ts";
import { FileHistoryButtons, HelpButton, LibraryOpenButton, SettingsButton, SidebarToggle, TracesButton } from "./components/app-buttons.tsx";
import { WindowCaptionControls } from "./components/window-caption-controls.tsx";
import { LibrarySidebar } from "./library/library-sidebar.tsx";
import { ErrorToast } from "./components/error-toast.tsx";
import { AgentPanel } from "./chat/agent-panel.tsx";
import { DetailsPanel } from "./details/details-panel.tsx";
import { HelpDialog } from "./help/help-dialog.tsx";
import { AssetPreview, PreviewActions } from "./workbench/preview/asset-preview.tsx";
import { FolderBrowser } from "./workbench/browser/folder-browser.tsx";
import { PreviewOverlay } from "./workbench/browser/preview-overlay.tsx";
import { pruneCanvasSaves } from "./workbench/canvas/canvas-saves.ts";
import { WorkbenchDocuments } from "./workbench/documents.ts";
import { flushPendingSaves } from "./workbench/pending-saves.ts";
import { existingLocation, remapLocation, ROOT_LOCATION, sameLocation, type BrowseLocation } from "./workbench/browser/folder-browser-model.ts";
import { useLibraryDisplay, type LibraryDisplay } from "./library/use-library-display.ts";
import { removeFolderFromSet, useExpandedFolders } from "./library/use-expanded-folders.ts";
import { TableView } from "./workbench/table/table-view.tsx";
import { TabStrip } from "./workbench/tab-strip.tsx";
import { useAssetHistory } from "./workbench/asset-history.ts";
import { activateTab, closeTab, insertTabs, moveTab, openInNewTab, setTabPinned, showPreviewTab, type TabOpenMode } from "./workbench/asset-tabs.ts";
import { useWorkbenchState } from "./workbench/use-workbench-state.ts";
import { findEditorExtension } from "../shared/editor-extension.ts";
import { useEditorExtensions } from "./editor-extensions.ts";

const SettingsPage = lazy(() => import("./settings/settings-page.tsx").then(({ SettingsPage }) => ({ default: SettingsPage })));
const GraphView = lazy(() => import("./workbench/graph/graph-view.tsx").then(({ GraphView }) => ({ default: GraphView })));
const CanvasEditor = lazy(() => import("./workbench/canvas/canvas-editor.tsx").then(({ CanvasEditor }) => ({ default: CanvasEditor })));

const EMPTY_LIBRARY: LibrarySnapshot = { rootPath: null, folders: [], assets: [], favoriteAssetIds: [], tags: [], assetTags: [] };
const NO_KEYS: ReadonlySet<string> = new Set();
const EMPTY_RELATIONS: AssetRelationsResult = { links: [] };
type FolderRename = { relativePath: string; view: "tree" | "browser" };

function joinWindowCorners(
	frame: { x: number; y: number; width: number; height: number } | null,
	shell: HTMLElement | null,
): string {
	if (!frame || !shell || frame.x + frame.width < shell.clientWidth - 2) return "";
	const top = frame.y <= 1 ? " window-top-right" : "";
	const bottom = frame.y + frame.height >= shell.clientHeight - 2 ? " window-bottom-right" : "";
	return top + bottom;
}

type LibraryCutItems = {
	token: string;
	assetIds: string[];
	folders: string[];
};

function sortProperties(properties: PropertyDefinition[]): PropertyDefinition[] {
	return [...properties].sort((a, b) => a.name.localeCompare(b.name));
}

/** Apply one main-process watcher event without refetching the whole library. */
function applyLibraryChange(current: LibrarySnapshot, change: LibraryChange): LibrarySnapshot {
	if (change.type === "reset") return change.snapshot;
	if (change.type === "error" || change.type === "enrichment" || change.type === "text_embed" || change.type === "image_vlm" || change.type === "video_vlm" || change.type === "audio_writeup") return current;
	if (change.type === "favorites") return { ...current, favoriteAssetIds: change.assetIds };
	if (change.type === "tags") return { ...current, tags: change.tags, assetTags: change.assetTags };
	if (change.type === "remove") {
		const assetTags = current.assetTags.filter((row) => row.assetId !== change.assetId);
		const used = new Set(assetTags.map((row) => row.tagId));
		return {
			...current,
			assets: current.assets.filter((asset) => asset.assetId !== change.assetId),
			favoriteAssetIds: current.favoriteAssetIds.filter((id) => id !== change.assetId),
			assetTags,
			tags: current.tags.filter((tag) => used.has(tag.tagId)),
		};
	}
	if (change.type === "folder_upsert") {
		return current.folders.includes(change.relativePath)
			? current
			: { ...current, folders: [...current.folders, change.relativePath].sort() };
	}
	if (change.type === "folder_rename") {
		// Swap the paths in one step. The `folder_remove` and `folder_upsert` that follow arrive as separate messages, and
		// a render between them would show neither path and look like the folder was deleted.
		const folders = new Set(current.folders.map((folder) => remapFolderPath(folder, change.from, change.to)));
		return { ...current, folders: [...folders].sort() };
	}
	if (change.type === "folder_remove") {
		const prefix = `${change.relativePath}/`;
		return {
			...current,
			folders: current.folders.filter(
				(folder) => folder !== change.relativePath && !folder.startsWith(prefix),
			),
		};
	}
	return {
		...current,
		assets: sortAssets([
			...current.assets.filter((asset) => asset.assetId !== change.asset.assetId),
			change.asset,
		]),
	};
}

export function App(): React.JSX.Element {
	useChatTooltips();
	const { t } = useLocale();
	const { extensions, loading: loadingExtensions } = useEditorExtensions();
	const [endpoint, setEndpoint] = useState<AgentEndpoint | null>(null);
	const [library, setLibrary] = useState<LibrarySnapshot>(EMPTY_LIBRARY);
	const [libraryOpening, setLibraryOpening] = useState(0);
	const documents = useMemo(() => new WorkbenchDocuments(), [library.rootPath, libraryOpening]);
	const documentsRef = useRef(documents);
	documentsRef.current = documents;
	const { confirm } = useConfirmation(library.rootPath);
	usePasteConflicts(library.rootPath);
	const [picked, setPicked] = useState<TreeSelection>(emptyTreeSelection);
	// The icon-mode tree shows `picked` only while it made that selection itself; a tile click in the browser replaces it.
	const [treePicked, setTreePicked] = useState<TreeSelection | null>(null);
	const treeOwnsPick = treePicked === picked;
	const libraryDisplay = useLibraryDisplay();
	const display: LibraryDisplay = { ...libraryDisplay, setFileDisplay: changeFileDisplay };
	const iconMode = libraryDisplay.fileDisplay === "icons";
	const assetIds = useMemo(() => new Set(library.assets.map((asset) => asset.assetId)), [library.assets]);
	const { workbenchView, setWorkbenchView, tabs, setTabs, documentPositions } = useWorkbenchState(library.rootPath, assetIds);
	const tabsRef = useRef(tabs);
	tabsRef.current = tabs;
	const [location, setLocation] = useState<BrowseLocation>(ROOT_LOCATION);
	const [revealAssetRequest, setRevealAssetRequest] = useState(0);
	// The file open in the icon-mode preview overlay. List mode has tabs instead.
	const [previewAssetId, setPreviewAssetId] = useState<string | null>(null);
	const selectedAssetId = picked.focus?.startsWith("asset:") ? picked.focus.slice("asset:".length) : null;
	const selectedFolder = picked.focus?.startsWith("folder:") ? picked.focus.slice("folder:".length) : null;
	const [canvasPreviewId, setCanvasPreviewId] = useState<string | null>(null);
	const canvasPlaybackPositions = useMemo(() => new Map<string, number>(), [library.rootPath]);
	const canvasIds = useMemo(() => new Set(library.assets.filter((asset) => isCanvasFile(asset.filename)).map((asset) => asset.assetId)), [library.assets]);
	const activeCanvas = useMemo(
		() => iconMode ? undefined : library.assets.find((asset) => asset.assetId === tabs.active && canvasIds.has(asset.assetId)),
		[iconMode, library.assets, tabs.active, canvasIds],
	);
	const canvasPreview = useMemo(() => library.assets.find((asset) => asset.assetId === canvasPreviewId), [library.assets, canvasPreviewId]);
	// The list workbench shows the active tab. Right-click, select all, and tree drops can move focus independently.
	const libraryAssetId = iconMode ? previewAssetId : tabs.active;
	// Table and Graph details follow the selection independently of the open file.
	const viewedAssetId = workbenchView === "library" ? libraryAssetId ?? (iconMode ? selectedAssetId : null) : selectedAssetId;
	const [renamingAssetId, setRenamingAssetId] = useState<string | null>(null);
	const [renamingFolder, setRenamingFolder] = useState<FolderRename | null>(null);
	const [cutItems, setCutItems] = useState<LibraryCutItems | null>(null);
	const refreshCutItems = useCallback(async (items: LibraryCutItems) => {
		if (!await window.loom.isLibraryClipboardCurrent(items.token)) {
			setCutItems((current) => current === items ? null : current);
		}
	}, []);
	useEffect(() => {
		if (!cutItems) return;
		const onFocus = () => { void refreshCutItems(cutItems).catch(() => undefined); };
		window.addEventListener("focus", onFocus);
		return () => window.removeEventListener("focus", onFocus);
	}, [cutItems, refreshCutItems]);
	const { collapsedFolders, setCollapsedFolders, resetCollapsedFolders } = useExpandedFolders(library.rootPath, library.folders);
	const [composerAttach, setComposerAttach] = useState<ComposerReference | null>(null);
	const visibleAssetId = workbenchView === "library" && libraryAssetId && assetIds.has(libraryAssetId) ? libraryAssetId : null;
	const navigation = useAssetHistory(library.rootPath, visibleAssetId, assetIds);
	const platform = uiPlatform(navigator.userAgent);
	const mac = platform === "mac";
	const windows = platform === "windows";
	const windowsPreview = mac && import.meta.env.DEV && import.meta.env.VITE_LOOM_WINDOWS_PREVIEW === "1";
	const macLayout = mac && !windowsPreview;
	const [properties, setProperties] = useState<PropertyDefinition[]>([]);
	const [propertyValues, setPropertyValues] = useState<AssetPropertyValue[]>([]);
	const [opening, setOpening] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [sandboxNotice, setSandboxNotice] = useState<ProcessSandboxNotice | null>(null);
	const [status, setStatus] = useState<string | null>(null);
	const statusCount = useRef(0);
	const [enrichment, setEnrichment] = useState<AssetEnrichment | undefined>();
	const [textEmbed, setTextEmbed] = useState<TextEmbedStatus | undefined>();
	const [imageVlm, setImageVlm] = useState<ImageVlmStatus | undefined>();
	const [videoVlm, setVideoVlm] = useState<VideoVlmStatus | undefined>();
	const [audioWriteup, setAudioWriteup] = useState<AudioWriteupStatus | undefined>();
	const [relations, setRelations] = useState<AssetRelationsResult>(EMPTY_RELATIONS);
	const [graphEdges, setGraphEdges] = useState<AssetRelation[]>([]);
	const [embedding, setEmbedding] = useState(false);
	const [describing, setDescribing] = useState(false);
	const [autoTagDescriptions, setAutoTagDescriptions] = useState(false);
	const [settingsOpen, setSettingsOpen] = useState(false);
	const [helpOpen, setHelpOpen] = useState(false);
	const [fullscreen, setFullscreen] = useState(false);
	useEffect(() => {
		const handleNavigation = (event: KeyboardEvent) => {
			if (event.defaultPrevented || isImeComposing(event) || event.repeat || event.shiftKey || event.ctrlKey
				|| !event.altKey || event.metaKey !== mac || settingsOpen || helpOpen || document.querySelector("dialog[open]")) return;
			const direction = event.key === "ArrowLeft" ? -1 : event.key === "ArrowRight" ? 1 : null;
			if (direction === null || !(direction < 0 ? navigation.canBack : navigation.canForward)) return;
			event.preventDefault();
			moveHistory(direction);
		};
		window.addEventListener("keydown", handleNavigation, true);
		return () => window.removeEventListener("keydown", handleNavigation, true);
	});
	const selectedAssetIdRef = useRef<string | null>(null);
	const detailRequests = useRef(new DetailRequestScope());
	const graphEdgesRefresh = useRef({ inFlight: false, dirty: false });
	detailRequests.current.select(viewedAssetId);
	const {
		shellRef,
		shellStyle,
		beginResize,
		libraryCollapsed,
		toggleLibraryCollapsed,
		resetLibraryWidth,
		resetSideWidth,
		resetBesideWidth,
	} = useResizableLayout();
	useEffect(() => {
		let alive = true;
		void window.loom.isFullscreen().then((value) => {
			if (alive) setFullscreen(value);
		});
		const stop = window.loom.onFullscreenChanged(setFullscreen);
		return () => {
			alive = false;
			stop();
		};
	}, []);
	useEffect(() => {
		let alive = true;
		let receivedLive = false;
		// Subscribe before reading the retained notice to close the startup gap.
		const stop = window.loom.onProcessSandboxDisabled((notice) => {
			receivedLive = true;
			if (alive) setSandboxNotice(notice);
		});
		void window.loom.getProcessSandboxNotice().then((notice) => {
			if (alive && !receivedLive) setSandboxNotice(notice);
		}).catch((cause) => {
			if (alive) setError(cause instanceof Error ? cause.message : String(cause));
		});
		return () => { alive = false; stop(); };
	}, []);

	function dismissSandboxNotice(): void {
		if (!sandboxNotice) return;
		const id = sandboxNotice.id;
		setSandboxNotice(null);
		void window.loom.acknowledgeProcessSandboxNotice(id).catch((cause) => {
			setError(cause instanceof Error ? cause.message : String(cause));
		});
	}
	const selectedAsset = useMemo(
		() => library.assets.find((asset) => asset.assetId === selectedAssetId) ?? null,
		[library.assets, selectedAssetId],
	);
	const viewedAsset = useMemo(
		() => library.assets.find((asset) => asset.assetId === viewedAssetId) ?? null,
		[library.assets, viewedAssetId],
	);
	useLayoutEffect(() => {
		setPreviewAssetId((current) => current && assetIds.has(current) ? current : null);
	}, [assetIds]);
	// A folder or tag that is gone leaves the browser on the nearest place that still exists.
	useEffect(() => {
		setLocation((current) => existingLocation(current, library));
	}, [library.folders, library.tags]);
	// The overlay belongs to the icon-mode Files view.
	useEffect(() => {
		if (!iconMode || workbenchView !== "library") setPreviewAssetId(null);
	}, [iconMode, workbenchView]);
	useEffect(() => setCanvasPreviewId(null), [libraryAssetId, workbenchView]);
	useEffect(() => pruneCanvasSaves(canvasIds), [canvasIds]);
	useEffect(() => window.loom.onFlushCanvasBeforeClose(async () => {
		try {
			await flushPendingSaves();
			return true;
		} catch (cause) {
			setError(cause instanceof Error ? cause.message : String(cause));
			return false;
		}
	}), []);
	// The sidebar tree follows the browser: the folders above it are open so it is visible. The folder itself keeps its
	// fold state, since the browser shows its contents. Clicking a tree row only moves the browser and leaves
	// the row's fold state to the arrow and the double click, so that one move skips this.
	const browsedFolder = location.kind === "folder" ? location.path : null;
	const treeClickedFolder = useRef<string | null>(null);
	useEffect(() => {
		const clicked = treeClickedFolder.current;
		treeClickedFolder.current = null;
		if (iconMode && browsedFolder && browsedFolder !== clicked) revealFolders(ancestorFolders(browsedFolder));
	}, [iconMode, browsedFolder]);
	const selectedKeys = useMemo(() => new Set(picked.keys), [picked.keys]);
	const selectedAssetIds = useMemo(
		() => new Set(picked.keys.filter((key) => key.startsWith("asset:")).map((key) => key.slice("asset:".length))),
		[picked.keys],
	);
	const selectionDrag = useMemo((): LibraryDrag | null => {
		const items = rootLibraryItems(cursorsForKeys(picked.keys, library.assets));
		if (items.assetIds.length + items.folders.length < 2) return null;
		return {
			kind: "batch",
			assets: items.assetIds.flatMap((assetId) => {
				const asset = library.assets.find((item) => item.assetId === assetId);
				return asset ? [{ assetId, path: asset.relativePath }] : [];
			}),
			folders: items.folders,
		};
	}, [picked.keys, library.assets]);
	const [gradingAssetId, setGradingAssetId] = useState<string | null>(null);
	const [welcomeDrop, setWelcomeDrop] = useState(false);
	const gradeable = !!viewedAsset && (
		(viewedAsset.type === "image" && isGradeableImage(viewedAsset.filename))
		|| (viewedAsset.type === "video" && isGradeableVideo(viewedAsset.filename))
	);
	const grading = gradeable && gradingAssetId === viewedAsset.assetId;
	const previewAsset = useMemo(
		() => library.assets.find((asset) => asset.assetId === previewAssetId) ?? null,
		[library.assets, previewAssetId],
	);
	const gradeVisible = workbenchView === "library" && grading && (!iconMode || previewAsset !== null);
	const openFile = iconMode ? previewAsset : viewedAsset;
	const outlineFile = openFile && canvasIds.has(openFile.assetId) ? canvasPreview : openFile;
	const outlineVisible = workbenchView === "library" && !!outlineFile && !loadingExtensions
		&& isMarkdownFile(outlineFile.filename) && !previewEditor(outlineFile);
	const [gradeHost, setGradeHost] = useState<HTMLDivElement | null>(null);
	const [outlineHost, setOutlineHost] = useState<HTMLDivElement | null>(null);
	// The chat keeps stable callbacks while navigation uses the current workbench state.
	const chatNavigation = useRef({ openChatAsset, openFolderReference });
	useLayoutEffect(() => {
		chatNavigation.current = { openChatAsset, openFolderReference };
	});
	const chatActions = useMemo(() => ({
		onOpenAsset: (assetId: string, lines?: SourceLineRange) => chatNavigation.current.openChatAsset(assetId, lines),
		onOpenFolder: (path: string) => chatNavigation.current.openFolderReference(path),
		onComposerAttachApplied: () => setComposerAttach(null),
		onOpenSettings: () => setSettingsOpen(true),
	}), []);
	// One product registry supplies identity, content, visibility and first-use policy.
	const panelViews: PanelView[] = [
		{ id: "agent", visible: true, title: t.app.agent, render: () => <AgentPanel endpoint={endpoint} libraryRoot={library.rootPath} assets={library.assets} folders={library.folders} composerAttach={composerAttach} {...chatActions} /> },
		{ id: "details", visible: true, title: t.app.details, initialJoin: ["agent"], render: () => <DetailsPanel
			asset={viewedAsset} properties={properties} propertyValues={propertyValues}
			tags={library.tags} assetTags={library.assetTags} onAddTag={addTag} onRemoveTag={removeTag}
			enrichment={enrichment} textEmbed={textEmbed} embedding={embedding} onEmbed={(force) => void embedSelected(force)}
			imageVlm={imageVlm} videoVlm={videoVlm} audioWriteup={audioWriteup} describing={describing} onDescribe={(indexAfter) => void describeSelected(indexAfter)}
			autoTagDescriptions={autoTagDescriptions} onAutoTagDescriptionsChange={setAutoTagDescriptions} onAddSuggestedTags={addSuggestedTags}
			relations={relations} assets={library.assets} relationTypes={relationTypes}
			onSelectAsset={(assetId) => { selectAsset(assetId); panels.focus("details"); }}
			onCreateRelation={createRelation} onRemoveRelation={removeRelation}
		/> },
		{ id: "grade", visible: gradeVisible, title: t.grade.panel, firstOpen: { place: { mode: "dock" }, join: ["details", "agent"] }, render: () => <div className="grade-panel-host" ref={setGradeHost} /> },
		{ id: "outline", visible: outlineVisible, title: t.preview.outline, firstOpen: { place: { mode: "dock" }, join: ["details", "agent"] }, activateOnShow: false, render: () => <div className="markdown-outline-host" ref={setOutlineHost} /> },
	];
	const panels = usePanelLayout(shellRef, panelViews);
	useEffect(() => {
		setGradingAssetId((current) => current === viewedAsset?.assetId ? current : null);
	}, [viewedAsset?.assetId]);

	useEffect(() => {
		void window.loom.getAgentEndpoint().then(setEndpoint).catch((cause) => {
			setError(cause instanceof Error ? cause.message : String(cause));
		});
		const initialLibrary = detailRequests.current.libraryGuard();
		void window.loom.getLibrarySnapshot().then(async (snapshot) => {
			if (!initialLibrary()) return;
			setLibrary(snapshot);
			resetCollapsedFolders(snapshot.rootPath, snapshot.folders);
			if (snapshot.rootPath) {
				const propertySnapshot = await window.loom.getPropertySnapshot();
				if (!initialLibrary()) return;
				setProperties(propertySnapshot.properties);
				setPropertyValues(propertySnapshot.values);
				const edges = await window.loom.listGraphRelations();
				if (initialLibrary()) setGraphEdges(edges);
			}
		}).catch((cause) => {
			if (initialLibrary()) setError(cause instanceof Error ? cause.message : String(cause));
		});

		return window.loom.onLibraryChanged((change) => {
			if (change.type === "reset") {
				setLibraryOpening((previous) => previous + 1);
				detailRequests.current.resetLibrary();
				setDescribing(false);
				setEmbedding(false);
				setError(null);
			}
			if (change.type === "error") {
				setError(change.message);
				return;
			}
			setLibrary((current) => applyLibraryChange(current, change));
			if (change.type === "remove") {
				setPropertyValues((current) => current.filter((value) => value.assetId !== change.assetId));
				setPicked((current) => withoutKey(current, assetKey(change.assetId)));
			}
			if (change.type === "reset") {
				resetCollapsedFolders(change.snapshot.rootPath, change.snapshot.folders);
				setPicked(emptyTreeSelection);
				setCutItems(null);
				setLocation(ROOT_LOCATION);
				setPreviewAssetId(null);
			}
			if (change.type === "folder_rename") followFolder(change.from, change.to);
			if (change.type === "folder_remove") {
				const prefix = `${change.relativePath}/`;
				setCollapsedFolders((current) => removeFolderFromSet(current, change.relativePath));
				setPicked((current) => withoutFolder(current, change.relativePath));
				setRenamingFolder((current) => {
					if (!current) return current;
					return current.relativePath === change.relativePath || current.relativePath.startsWith(prefix) ? null : current;
				});
			}
			if (change.type === "enrichment" && change.assetId === selectedAssetIdRef.current) {
				readDetail("enrichment", change.assetId, () => window.loom.getAssetEnrichment(change.assetId), setEnrichment);
			}
			if (change.type === "text_embed" && change.assetId === selectedAssetIdRef.current) {
				readDetail("text_embed", change.assetId, () => window.loom.getTextEmbedStatus(change.assetId), setTextEmbed);
			}
			if (change.type === "image_vlm" && change.assetId === selectedAssetIdRef.current) {
				readDetail("image_vlm", change.assetId, () => window.loom.getImageVlmStatus(change.assetId), setImageVlm);
				readDetail("text_embed", change.assetId, () => window.loom.getTextEmbedStatus(change.assetId), setTextEmbed);
			}
			if (change.type === "video_vlm" && change.assetId === selectedAssetIdRef.current) {
				readDetail("video_vlm", change.assetId, () => window.loom.getVideoVlmStatus(change.assetId), setVideoVlm);
				readDetail("text_embed", change.assetId, () => window.loom.getTextEmbedStatus(change.assetId), setTextEmbed);
			}
			if (change.type === "audio_writeup" && change.assetId === selectedAssetIdRef.current) {
				readDetail("audio_writeup", change.assetId, () => window.loom.getAudioWriteupStatus(change.assetId), setAudioWriteup);
				readDetail("text_embed", change.assetId, () => window.loom.getTextEmbedStatus(change.assetId), setTextEmbed);
			}
			if (change.type === "upsert" || change.type === "remove" || change.type === "reset") {
				scheduleGraphEdgesRefresh();
				if (selectedAssetIdRef.current) {
					const assetId = selectedAssetIdRef.current;
					readDetail("relations", assetId, () => window.loom.getAssetRelations(assetId), setRelations, () => setRelations(EMPTY_RELATIONS));
				}
			}
		});
	}, []);

	function scheduleGraphEdgesRefresh(): void {
		const state = graphEdgesRefresh.current;
		if (state.inFlight) {
			state.dirty = true;
			return;
		}
		state.inFlight = true;
		state.dirty = false;
		const currentLibrary = detailRequests.current.libraryGuard();
		void window.loom.listGraphRelations()
			.then((edges) => { if (currentLibrary()) setGraphEdges(edges); })
			.catch(() => { if (currentLibrary()) setGraphEdges([]); })
			.finally(() => {
				state.inFlight = false;
				if (state.dirty) scheduleGraphEdgesRefresh();
			});
	}

	function readDetail<T>(lane: string, assetId: string, read: () => Promise<T>, apply: (value: T) => void, failed?: () => void): void {
		const current = detailRequests.current.request(lane, assetId);
		void read().then((value) => { if (current()) apply(value); })
			.catch(() => { if (current()) failed?.(); });
	}

	selectedAssetIdRef.current = viewedAssetId;

	useEffect(() => {
		if (workbenchView !== "graph" || !library.rootPath) return;
		scheduleGraphEdgesRefresh();
	}, [workbenchView, library.rootPath, library.assets.length]);

	useEffect(() => {
		setDescribing(false);
		setEmbedding(false);
		if (!viewedAssetId) {
			setEnrichment(undefined);
			setTextEmbed(undefined);
			setImageVlm(undefined);
			setVideoVlm(undefined);
			setAudioWriteup(undefined);
			setRelations(EMPTY_RELATIONS);
			return;
		}
		readDetail("enrichment", viewedAssetId, () => window.loom.getAssetEnrichment(viewedAssetId), setEnrichment, () => setEnrichment(undefined));
		readDetail("text_embed", viewedAssetId, () => window.loom.getTextEmbedStatus(viewedAssetId), setTextEmbed, () => setTextEmbed(undefined));
		readDetail("image_vlm", viewedAssetId, () => window.loom.getImageVlmStatus(viewedAssetId), setImageVlm, () => setImageVlm(undefined));
		readDetail("video_vlm", viewedAssetId, () => window.loom.getVideoVlmStatus(viewedAssetId), setVideoVlm, () => setVideoVlm(undefined));
		readDetail("audio_writeup", viewedAssetId, () => window.loom.getAudioWriteupStatus(viewedAssetId), setAudioWriteup, () => setAudioWriteup(undefined));
		readDetail("relations", viewedAssetId, () => window.loom.getAssetRelations(viewedAssetId), setRelations, () => setRelations(EMPTY_RELATIONS));
	}, [viewedAssetId, library.rootPath]);

	useEffect(() => {
		void window.loom.setUiSelection(
			viewedAsset
				? {
					assetId: viewedAsset.assetId,
					path: viewedAsset.relativePath,
					assetType: viewedAsset.type,
				}
				: null,
		);
	}, [viewedAsset]);

	// Depend on the path, not the asset object: an update that keeps the path must not reopen a folder the user collapsed.
	// `picked` is replaced on every selection, so clicking the already selected file reopens its folders too.
	const selectedPath = selectedAsset?.relativePath;
	useEffect(() => {
		if (!selectedPath) return;
		const folders = ancestorFolders(selectedPath);
		if (folders.length === 0) return;
		setCollapsedFolders((current) => {
			let changed = false;
			const next = new Set(current);
			for (const folder of folders) {
				if (next.delete(folder)) changed = true;
			}
			return changed ? next : current;
		});
	}, [selectedPath, picked]);
	const relationTypes = useMemo(
		() => [...new Set(graphEdges.map((edge) => edge.type))].sort(),
		[graphEdges],
	);

	async function refreshRelations(): Promise<void> {
		setGraphEdges(await window.loom.listGraphRelations());
		if (selectedAssetIdRef.current) {
			setRelations(await window.loom.getAssetRelations(selectedAssetIdRef.current));
		}
	}

	async function createRelation(fromAssetId: string, toAssetId: string, type: string): Promise<void> {
		setError(null);
		try {
			await window.loom.createRelation(fromAssetId, toAssetId, type);
			await refreshRelations();
		} catch (cause) {
			setError(cause instanceof Error ? cause.message : String(cause));
			throw cause;
		}
	}

	async function removeRelation(relationId: string): Promise<void> {
		setError(null);
		try {
			await window.loom.removeRelation(relationId);
			await refreshRelations();
		} catch (cause) {
			setError(cause instanceof Error ? cause.message : String(cause));
			throw cause;
		}
	}

	function revealFolders(relativePaths: readonly string[]): void {
		setCollapsedFolders((current) => {
			const next = new Set(current);
			for (const relativePath of relativePaths) {
				next.delete(relativePath);
				let parent = parentFolder(relativePath);
				while (parent) {
					next.delete(parent);
					parent = parentFolder(parent);
				}
			}
			return next;
		});
	}

	function toggleFolder(relativePath: string): void {
		setCollapsedFolders((current) => {
			const next = new Set(current);
			if (next.has(relativePath)) next.delete(relativePath);
			else next.add(relativePath);
			return next;
		});
	}

	function showListAsset(assetId: string): void {
		setTabs((current) => showPreviewTab(current, assetId));
		if (canvasIds.has(assetId)) setWorkbenchView("library");
	}

	/**
	 * Look at a file: show it in a tab, or in icon mode open it in the preview overlay over its folder.
	 * Outside the Files view icon mode only selects it, since there is nothing to open it in.
	 */
	function selectAsset(assetId: string): void {
		showAsset(assetId, workbenchView === "library");
	}

	function selectAssetForDetails(assetId: string): void {
		setPicked(singleSelection(assetKey(assetId)));
		panels.focus("details");
	}

	function showAsset(assetId: string, previewInBrowser: boolean): void {
		setPicked(singleSelection(assetKey(assetId)));
		if (!iconMode) {
			showListAsset(assetId);
			return;
		}
		if (!previewInBrowser) return;
		// Stay on a favorites or tag view that already lists it; otherwise browse to its folder.
		const asset = library.assets.find((item) => item.assetId === assetId);
		if (asset && !(location.kind !== "folder" && browseHolds(location, assetId))) {
			setLocation({ kind: "folder", path: parentFolder(asset.relativePath) });
		}
		setPreviewAssetId(assetId);
	}

	function openReference(assetId: string, heading?: string): void {
		if (!assetIds.has(assetId)) return;
		if (heading) navigation.followHeading(assetId, heading);
		if (assetId !== visibleAssetId) selectAsset(assetId);
	}

	function openAssetInLibrary(assetId: string): void {
		if (!assetIds.has(assetId)) return;
		setWorkbenchView("library");
		showAsset(assetId, true);
	}

	function openChatAsset(assetId: string, lines?: SourceLineRange): void {
		if (!lines) return selectAsset(assetId);
		const asset = library.assets.find((item) => item.assetId === assetId);
		if (!asset) return;
		if (supportsSourceLineReferences(asset.filename, asset.size)) navigation.followLines(assetId, lines);
		openAssetInLibrary(assetId);
	}

	function previewEditor(asset: Asset): ReturnType<typeof findEditorExtension> {
		if (navigation.sourceAssetId === asset.assetId) return undefined;
		return findEditorExtension(extensions, asset.filename);
	}

	function moveHistory(direction: -1 | 1): void {
		const assetId = navigation.move(direction);
		if (assetId && assetId !== visibleAssetId) openAssetInLibrary(assetId);
	}

	function browseHolds(where: BrowseLocation, assetId: string): boolean {
		if (where.kind === "favorites") return library.favoriteAssetIds.includes(assetId);
		if (where.kind === "tag") return library.assetTags.some((row) => row.tagId === where.tagId && row.assetId === assetId);
		return false;
	}

	/**
	 * Keep the folder in view when switching layouts. Returning to the list also shows the focused file in a tab.
	 */
	function changeFileDisplay(next: FileDisplay): void {
		if (next === libraryDisplay.fileDisplay) return;
		libraryDisplay.setFileDisplay(next);
		if (next === "icons") {
			const focus = picked.focus;
			if (!focus) return;
			const asset = focus.startsWith("asset:") ? library.assets.find((item) => item.assetId === focus.slice("asset:".length)) : undefined;
			const dest = focus.startsWith("folder:") ? focus.slice("folder:".length) : asset ? parentFolder(asset.relativePath) : null;
			if (dest === null) return;
			const parentOf = (key: string): string | null => {
				if (key.startsWith("folder:")) return parentFolder(key.slice("folder:".length));
				const item = library.assets.find((candidate) => candidate.assetId === key.slice("asset:".length));
				return item ? parentFolder(item.relativePath) : null;
			};
			const keys = picked.keys.filter((key) => parentOf(key) === dest);
			setLocation({ kind: "folder", path: dest });
			setPicked(keys.length === 0 ? emptyTreeSelection : { keys, anchor: keys.includes(picked.anchor ?? "") ? picked.anchor : keys[0], focus: keys.includes(focus) ? focus : keys[0] });
		} else if (workbenchView === "library" && selectedAssetId && library.assets.some((asset) => asset.assetId === selectedAssetId)) {
			showListAsset(selectedAssetId);
		} else if (!picked.focus && location.kind === "folder" && location.path) {
			selectFolder(location.path);
			revealFolders(ancestorFolders(location.path));
		}
	}

	/** Move the browser. What was selected is no longer on screen, so the selection is dropped. */
	function browseTo(next: BrowseLocation): void {
		setLocation(next);
		setPicked(emptyTreeSelection);
	}

	/** The folder new files and pastes go to in icon mode: the one on screen. */
	function browsedPath(): string {
		return location.kind === "folder" ? location.path : "";
	}

	/** Select what a move or paste produced, if it landed where the browser is looking. */
	function selectLanded(destFolder: string, keys: string[], focus: string | undefined): void {
		if (iconMode && destFolder !== browsedPath()) {
			setPicked(emptyTreeSelection);
			return;
		}
		if (focus) setPicked({ keys, anchor: focus, focus });
	}

	/**
	 * Everything the UI remembers by folder path follows a rename or move. The library sends this before the matching
	 * `folder_remove`, so the folder is never mistaken for a deleted one and the browser is not sent back to the root.
	 */
	function followFolder(from: string, to: string): void {
		setLocation((current) => remapLocation(current, from, to));
		setPicked((current) => remapFolderSelection(current, from, to));
		setTreePicked((current) => current && remapFolderSelection(current, from, to));
		setCollapsedFolders((current) => remapFolderSet(current, from, to));
		setRenamingFolder((current) => current && remapFolderPath(current.relativePath, from, to) !== current.relativePath
			? { ...current, relativePath: remapFolderPath(current.relativePath, from, to) }
			: current);
	}

	/**
	 * A box drag in the graph picks files in the same selection the file tree uses.
	 * A click on empty canvas passes no files and, without a modifier, clears.
	 */
	function boxSelectAssets(assetIds: string[], add: boolean): void {
		setPicked((current) => assetIds.length === 0 && !add ? clearAssetSelection(current) : boxSelect(current, assetIds, add));
	}

	/** Open a new tab. The tree and Details follow it. */
	function openAssetInNewTab(assetId: string, mode?: TabOpenMode): void {
		if (iconMode) {
			selectAsset(assetId);
			return;
		}
		setTabs((current) => openInNewTab(current, assetId, mode));
		setPicked(singleSelection(assetKey(assetId)));
		if (canvasIds.has(assetId)) {
			setPreviewAssetId(null);
			setWorkbenchView("library");
		}
	}

	/** Library files dropped on the tab strip become tabs; the first one is shown and selected. */
	function openDroppedFiles(assetIds: string[], beforeId: string | null): void {
		const known = new Set(library.assets.map((asset) => asset.assetId));
		const ids = assetIds.filter((id) => known.has(id));
		if (ids.length === 0) return;
		setTabs((current) => insertTabs(current, ids, beforeId));
		setPicked(singleSelection(assetKey(ids[0])));
	}

	function activateAssetTab(assetId: string): void {
		if (tabs.active === assetId) return;
		setPreviewAssetId(null);
		setTabs((current) => activateTab(current, assetId));
		clearLibrarySelection();
	}

	function locateAssetInTree(assetId: string): void {
		setPicked(singleSelection(assetKey(assetId)));
	}

	function locateCanvasAsset(assetId: string): void {
		const asset = library.assets.find((item) => item.assetId === assetId);
		if (!asset) return;
		locateAssetInTree(assetId);
		setRevealAssetRequest((current) => current + 1);
		if (iconMode) {
			setLocation({ kind: "folder", path: parentFolder(asset.relativePath) });
			setPreviewAssetId(null);
		} else if (libraryCollapsed) {
			toggleLibraryCollapsed();
		}
	}

	async function showAssetTabContextMenu(assetId: string): Promise<void> {
		const sameLibrary = detailRequests.current.libraryGuard();
		try {
			const action = await window.loom.showAssetTabContextMenu(!tabs.previews.includes(assetId));
			if (!sameLibrary()) return;
			if (action === "locate") locateAssetInTree(assetId);
			else if (action !== null) setTabs((current) => setTabPinned(current, assetId, action === "pin"));
		} catch (cause) {
			setError(cause instanceof Error ? cause.message : String(cause));
		}
	}

	/** Closing a tab shows its neighbour, and the tree selection follows it. */
	async function saveBeforeClosingDocument(assetId: string): Promise<boolean> {
		try {
			if (documents.get(assetId)) await flushPendingSaves(assetId);
			return documentsRef.current === documents;
		} catch (cause) {
			setError(cause instanceof Error ? cause.message : String(cause));
			return false;
		}
	}

	async function closeAssetTab(assetId: string): Promise<void> {
		if (!await saveBeforeClosingDocument(assetId)) return;
		const current = tabsRef.current;
		const next = closeTab(current, assetId);
		setTabs(next);
		tabsRef.current = next;
		if (next.active === current.active) return;
		setPicked(next.active ? singleSelection(assetKey(next.active)) : emptyTreeSelection);
	}

	function selectFolder(relativePath: string): void {
		setPicked(singleSelection(folderKey(relativePath)));
	}

	function openFolderReference(relativePath: string): void {
		if (!library.folders.includes(relativePath)) return;
		revealFolders([relativePath]);
		selectFolder(relativePath);
		if (libraryCollapsed) toggleLibraryCollapsed();
		if (iconMode) {
			setLocation({ kind: "folder", path: relativePath });
			setPreviewAssetId(null);
		}
	}

	function clearLibrarySelection(): void {
		setPicked(emptyTreeSelection);
	}

	/** The folder on screen is the tree cursor until the tree makes its own selection. */
	function treeSelection(): TreeSelection {
		return iconMode && !treeOwnsPick
			? (location.kind === "folder" && location.path ? singleSelection(folderKey(location.path)) : emptyTreeSelection)
			: picked;
	}

	function chooseTreeKey(key: string, mode: PointerMode, rows: readonly TreeRow[]): void {
		const next = pointerSelect(treeSelection(), rows, key, mode);
		setPicked(next);
		if (iconMode) setTreePicked(next);
		// Modified clicks build a selection without changing the preview.
		if (!iconMode && mode === "replace" && next.focus?.startsWith("asset:")) {
			showListAsset(next.focus.slice("asset:".length));
		}
	}

	function cancelRename(): void {
		setRenamingAssetId(null);
		setRenamingFolder(null);
	}

	function beginFolderRename(relativePath: string, fromTree = false): void {
		setRenamingFolder({ relativePath, view: fromTree || !iconMode ? "tree" : "browser" });
	}

	function pasteDestination(selection: TreeSelection, fromTree: boolean): string {
		if (iconMode && !fromTree) return browsedPath();
		const focus = selection.focus;
		if (!focus) return "";
		if (focus.startsWith("folder:")) return focus.slice("folder:".length);
		const asset = library.assets.find((item) => item.assetId === focus.slice("asset:".length));
		return asset ? parentFolder(asset.relativePath) : "";
	}

	async function copySelection(selection: TreeSelection, move: boolean): Promise<void> {
		const items = rootLibraryItems(cursorsForKeys(selection.keys, library.assets));
		if (items.assetIds.length === 0 && items.folders.length === 0) return;
		const sameLibrary = detailRequests.current.libraryGuard();
		try {
			const token = await window.loom.copyLibraryItems(items.assetIds, items.folders, move);
			if (sameLibrary()) setCutItems(move ? { ...items, token } : null);
		} catch (cause) {
			if (sameLibrary()) setError(cause instanceof Error ? cause.message : String(cause));
		}
	}

	function revealCreatedFolder(relativePath: string, fromTree: boolean): void {
		if (iconMode && !fromTree) setLocation({ kind: "folder", path: parentFolder(relativePath) });
		const next = singleSelection(folderKey(relativePath));
		setPicked(next);
		if (iconMode && fromTree) setTreePicked(next);
		beginFolderRename(relativePath, fromTree);
		revealFolders([relativePath]);
	}

	async function createFolderIn(parentRelativePath: string, fromTree = false): Promise<void> {
		if (!library.rootPath) return;
		setError(null);
		try {
			revealCreatedFolder(await window.loom.createFolder(parentRelativePath), fromTree);
		} catch (cause) {
			setError(cause instanceof Error ? cause.message : String(cause));
		}
	}

	function beginStatus(label: string): () => void {
		statusCount.current += 1;
		const show = window.setTimeout(() => {
			if (statusCount.current > 0) setStatus(label);
		}, 400);
		return () => {
			window.clearTimeout(show);
			statusCount.current -= 1;
			if (statusCount.current === 0) setStatus(null);
		};
	}

	async function whileBusy<T>(label: string, work: () => Promise<T>): Promise<T> {
		const end = beginStatus(label);
		try {
			return await work();
		} finally {
			end();
		}
	}

	async function withTrashNotice<T>(work: () => Promise<T>): Promise<T> {
		const end: { current: (() => void) | null } = { current: null };
		const unsubscribe = window.loom.onTrashStarted(() => {
			if (!end.current) end.current = beginStatus(t.library.deleting);
		});
		try {
			return await work();
		} finally {
			unsubscribe();
			end.current?.();
		}
	}

	function showPlaced(destFolder: string, placed: { assets: { assetId: string }[]; folders: string[] }): void {
		const keys = [...placed.folders.map(folderKey), ...placed.assets.map((asset) => assetKey(asset.assetId))];
		const focus = placed.assets[0] ? assetKey(placed.assets[0].assetId) : keys[0];
		selectLanded(destFolder, keys, focus);
		revealFolders(destFolder ? [destFolder, ...placed.folders] : placed.folders);
	}

	async function placeExternalPaths(absolutePaths: string[], destFolder: string, move: boolean): Promise<void> {
		if (absolutePaths.length === 0) return;
		setError(null);
		try {
			const placed = await window.loom.placePathsInto(absolutePaths, destFolder, move);
			if (placed.assets.length || placed.folders.length) showPlaced(destFolder, placed);
		} catch (cause) {
			setError(cause instanceof Error ? cause.message : String(cause));
		}
	}

	async function pasteInto(destFolder: string, targetIsSelectedFolder = false): Promise<void> {
		await whileBusy(t.library.pasting, async () => {
			const sameLibrary = detailRequests.current.libraryGuard();
			setError(null);
			try {
				const placed = await window.loom.pasteFromClipboard(destFolder, targetIsSelectedFolder);
				if (sameLibrary() && placed && (placed.assets.length || placed.folders.length)) showPlaced(placed.destinationFolder, placed);
			} catch (cause) {
				if (sameLibrary()) setError(cause instanceof Error ? cause.message : String(cause));
			} finally {
				if (cutItems) await refreshCutItems(cutItems).catch(() => undefined);
			}
		});
	}

	async function dropExternalFiles(destFolder: string, files: File[]): Promise<void> {
		const paths: string[] = [];
		for (const file of files) {
			try {
				const path = window.loom.pathForFile(file);
				if (path) paths.push(path);
			} catch {
				// Skip entries without a local path.
			}
		}
		if (paths.length === 0) {
			setError(t.library.importFailed);
			return;
		}
		await whileBusy(t.library.pasting, () => placeExternalPaths(paths, destFolder, false));
	}

	async function dropLibraryItem(destFolder: string, item: LibraryDrag): Promise<void> {
		if (!canDropLibraryItem(destFolder, item)) return;
		setError(null);
		try {
			if (item.kind === "batch") {
				const movedAssets = item.assets.length > 0
					? await window.loom.moveAssetsInto(item.assets.map((asset) => asset.assetId), destFolder)
					: [];
				const movedFolders: string[] = [];
				for (const folder of item.folders) {
					const moved = await window.loom.moveFolderInto(folder, destFolder);
					movedFolders.push(moved);
				}
				const keys = [...movedFolders.map(folderKey), ...movedAssets.map((asset) => assetKey(asset.assetId))];
				const focus = movedAssets[0] ? assetKey(movedAssets[0].assetId) : keys[0];
				selectLanded(destFolder, keys, focus);
				revealFolders(movedFolders);
			} else if (item.kind === "asset") {
				const moved = await window.loom.moveAssetsInto([item.assetId], destFolder);
				if (moved[0] && iconMode) selectLanded(destFolder, [assetKey(moved[0].assetId)], assetKey(moved[0].assetId));
				else if (moved[0]) selectAsset(moved[0].assetId);
			} else {
				const moved = await window.loom.moveFolderInto(item.relativePath, destFolder);
				if (iconMode) selectLanded(destFolder, [folderKey(moved)], folderKey(moved));
				else selectFolder(moved);
				revealFolders([moved]);
			}
		} catch (cause) {
			setError(cause instanceof Error ? cause.message : String(cause));
		}
	}

	function attachToChat(reference: ComposerReference): void {
		if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
		panels.focus("agent");
		setComposerAttach(reference);
	}

	async function showAssetContextMenu(asset: Asset): Promise<void> {
		const next = contextSelection(picked, assetKey(asset.assetId));
		const sameLibrary = detailRequests.current.libraryGuard();
		const directory = parentFolder(asset.relativePath);
		setPicked(next);
		setError(null);
		try {
			const action = await window.loom.showAssetContextMenu(asset.assetId, next.keys.length === 1, !iconMode);
			if (!sameLibrary()) return;
			if (action === "open") {
				selectAsset(asset.assetId);
			} else if (action === "open_in_new_tab") {
				openAssetInNewTab(asset.assetId, "preview");
			} else if (action === "favorite" || action === "unfavorite") {
				await window.loom.setFavorite(asset.assetId, action === "favorite");
			} else if (action === "add_to_chat") {
				attachToChat({
					type: "asset_ref",
					assetId: asset.assetId,
					path: asset.relativePath,
					assetType: asset.type,
				});
			} else if (action === "rename" && next.keys.length === 1) {
				setRenamingAssetId(asset.assetId);
			} else if (action === "copy" || action === "cut") {
				await copySelection(next, action === "cut");
			} else if (action === "paste") {
				await pasteInto(directory);
			} else if (action === "new_folder") {
				await createFolderIn(directory);
			} else if (action === "new_md_file") {
				await createMarkdownIn(directory);
			} else if (action === "new_canvas") {
				await createCanvasIn(directory);
			} else if (action === "copy_path") {
				await copySelectionPaths(next);
			} else if (action === "reveal") {
				await window.loom.revealAsset(asset.assetId);
			} else if (action === "trash") {
				if (await trashSelection(next)) clearLibrarySelection();
			}
		} catch (cause) {
			if (sameLibrary()) setError(cause instanceof Error ? cause.message : String(cause));
		}
	}

	async function showFolderContextMenu(relativePath: string, fromTree = false): Promise<void> {
		const key = folderKey(relativePath);
		const next = relativePath ? contextSelection(fromTree ? treeSelection() : picked, key) : singleSelection(key);
		if (relativePath) {
			setPicked(next);
			if (iconMode && fromTree) setTreePicked(next);
		}
		const sameLibrary = detailRequests.current.libraryGuard();
		setError(null);
		try {
			const action = await window.loom.showFolderContextMenu(relativePath, next.keys.length === 1);
			if (!sameLibrary()) return;
			if (action === "rename" && next.keys.length === 1) {
				beginFolderRename(relativePath, fromTree);
			} else if (action === "copy" || action === "cut") {
				await copySelection(next, action === "cut");
			} else if (action === "paste") {
				await pasteInto(relativePath, true);
			} else if (action === "new_folder") {
				await createFolderIn(relativePath, fromTree);
			} else if (action === "new_md_file") {
				await createMarkdownIn(relativePath);
			} else if (action === "new_canvas") {
				await createCanvasIn(relativePath);
			} else if (action === "copy_path") {
				await copySelectionPaths(next);
			} else if (action === "reveal") {
				await window.loom.revealFolder(relativePath);
			} else if (action === "trash") {
				if (await trashSelection(next)) clearLibrarySelection();
			}
		} catch (cause) {
			if (sameLibrary()) setError(cause instanceof Error ? cause.message : String(cause));
		}
	}

	async function showLibraryContextMenu(relativePath: string, fromTree = false): Promise<void> {
		if (!library.rootPath) return;
		const sameLibrary = detailRequests.current.libraryGuard();
		setError(null);
		try {
			const action = await window.loom.showLibraryContextMenu();
			if (!sameLibrary()) return;
			if (action === "new_folder") await createFolderIn(relativePath, fromTree);
			else if (action === "paste") await pasteInto(relativePath);
			else if (action === "new_canvas") await createCanvasIn(relativePath);
			else if (action === "new_md_file") await createMarkdownIn(relativePath);
		} catch (cause) {
			if (sameLibrary()) setError(cause instanceof Error ? cause.message : String(cause));
		}
	}

	async function createMarkdownIn(relativePath: string): Promise<void> {
		const sameLibrary = detailRequests.current.libraryGuard();
		const asset = await window.loom.createMarkdownFile(relativePath);
		if (!sameLibrary()) return;
		if (iconMode) {
			setWorkbenchView("library");
			setLocation({ kind: "folder", path: relativePath });
			setPicked(singleSelection(assetKey(asset.assetId)));
		} else {
			revealFolders(ancestorFolders(asset.relativePath));
			selectAsset(asset.assetId);
		}
		setRenamingAssetId(asset.assetId);
	}

	async function createCanvasIn(relativePath: string): Promise<void> {
		const sameLibrary = detailRequests.current.libraryGuard();
		const asset = await window.loom.createCanvasFile(relativePath);
		if (!sameLibrary()) return;
		setLibrary((current) => applyLibraryChange(current, { type: "upsert", asset }));
		setWorkbenchView("library");
		setPicked(singleSelection(assetKey(asset.assetId)));
		if (iconMode) {
			setLocation({ kind: "folder", path: relativePath });
			setPreviewAssetId(null);
		} else {
			revealFolders(ancestorFolders(asset.relativePath));
			showListAsset(asset.assetId);
		}
		setRenamingAssetId(asset.assetId);
	}

	async function duplicateSelection(selection: TreeSelection = picked): Promise<void> {
		const { assetIds } = rootLibraryItems(cursorsForKeys(selection.keys, library.assets));
		if (assetIds.length === 0) return;
		setError(null);
		try {
			const created = [];
			for (const assetId of assetIds) created.push(await window.loom.duplicateAsset(assetId));
			const keys = created.map((asset) => assetKey(asset.assetId));
			setPicked({ keys, anchor: keys[0], focus: keys[0] });
		} catch (cause) {
			setError(cause instanceof Error ? cause.message : String(cause));
		}
	}

	async function copySelectionPaths(selection: TreeSelection = picked): Promise<void> {
		const items = rootLibraryItems(cursorsForKeys(selection.keys, library.assets));
		if (items.assetIds.length === 0 && items.folders.length === 0) return;
		setError(null);
		try {
			await window.loom.copyLibraryPaths(items.assetIds, items.folders);
			if (cutItems) await refreshCutItems(cutItems);
		} catch (cause) {
			setError(cause instanceof Error ? cause.message : String(cause));
		}
	}

	async function togglePreviewFavorite(asset: Asset): Promise<void> {
		setError(null);
		try {
			await window.loom.setFavorite(asset.assetId, !library.favoriteAssetIds.includes(asset.assetId));
		} catch (cause) {
			setError(cause instanceof Error ? cause.message : String(cause));
		}
	}

	async function confirmTrash(items: { assetIds: readonly string[]; folders: readonly string[] }): Promise<boolean> {
		const platform = uiPlatform(navigator.userAgent);
		let title: string;
		let description: string;
		if (items.assetIds.length === 1 && items.folders.length === 0) {
			const asset = library.assets.find((item) => item.assetId === items.assetIds[0]);
			if (!asset) return false;
			title = t.menu.trashAsset(asset.filename, platform);
			description = t.menu.trashAssetDetail(platform);
		} else if (items.folders.length === 1 && items.assetIds.length === 0) {
			const name = items.folders[0].split("/").at(-1)!;
			title = t.menu.trashFolder(name, platform);
			description = t.menu.trashFolderDetail(platform);
		} else {
			title = t.menu.trashItems(items.assetIds.length + items.folders.length, platform);
			description = t.menu.trashItemsDetail(platform);
		}
		return confirm({ title, description, confirmLabel: t.menu.moveToTrash(platform), tone: "warning" });
	}

	async function trashPreviewed(assetId: string): Promise<void> {
		if (!await confirmTrash({ assetIds: [assetId], folders: [] })) return;
		setError(null);
		try {
			await withTrashNotice(() => window.loom.trashAsset(assetId));
		} catch (cause) {
			setError(cause instanceof Error ? cause.message : String(cause));
		}
	}

	async function revealSelected(selection: TreeSelection): Promise<void> {
		setError(null);
		try {
			const cursor = cursorsForKeys(selection.focus ? [selection.focus] : [], library.assets)[0];
			if (cursor?.kind === "folder") await window.loom.revealFolder(cursor.relativePath);
			else if (cursor?.kind === "asset") await window.loom.revealAsset(cursor.assetId);
		} catch (cause) {
			setError(cause instanceof Error ? cause.message : String(cause));
		}
	}

	async function trashSelection(selection: TreeSelection = picked): Promise<boolean> {
		const items = rootLibraryItems(cursorsForKeys(selection.keys, library.assets));
		if (items.assetIds.length === 0 && items.folders.length === 0) return false;
		if (!await confirmTrash(items)) return false;
		return withTrashNotice(() => {
			if (items.assetIds.length === 1 && items.folders.length === 0) return window.loom.trashAsset(items.assetIds[0]);
			if (items.folders.length === 1 && items.assetIds.length === 0) return window.loom.trashFolder(items.folders[0]);
			return window.loom.trashLibraryItems(items.assetIds, items.folders);
		});
	}

	/** Change the selection by `edit`; made in the icon-mode tree, the tree then shows it. */
	function pickRows(edit: (current: TreeSelection, rows: readonly TreeRow[]) => TreeSelection, rows: readonly TreeRow[], fromTree: boolean): void {
		const base = fromTree ? treeSelection() : picked;
		const next = edit(base, rows);
		setPicked(next);
		if (fromTree && iconMode) setTreePicked(next);
	}

	function onLibraryKeyDown(event: React.KeyboardEvent, rows: readonly TreeRow[], folding: boolean, fromTree = false): void {
		if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) return;
		if (isImeComposing(event.nativeEvent)) return;
		if (!library.rootPath) return;
		const selection = fromTree ? treeSelection() : picked;
		const mod = event.metaKey || event.ctrlKey;
		const key = event.key.toLowerCase();
		const mac = uiPlatform(navigator.userAgent) === "mac";
		if (event.altKey && mod && event.code === "KeyC") {
			event.preventDefault();
			void copySelectionPaths(selection);
		} else if (event.altKey && mod && event.code === "KeyR") {
			event.preventDefault();
			void revealSelected(selection);
		} else if (mod && !event.altKey && !event.shiftKey && key === "a") {
			event.preventDefault();
			pickRows(selectVisible, rows, fromTree);
		} else if (mod && !event.altKey && (key === "c" || key === "x")) {
			event.preventDefault();
			void copySelection(selection, key === "x");
		} else if (mod && !event.altKey && key === "v") {
			event.preventDefault();
			const targetIsSelectedFolder = (!iconMode || fromTree) && selection.focus?.startsWith("folder:");
			void pasteInto(pasteDestination(selection, fromTree), targetIsSelectedFolder);
		} else if (mod && !event.altKey && !event.shiftKey && key === "d") {
			event.preventDefault();
			void duplicateSelection(selection);
		} else if (isLibraryRenameKey(event, mac)) {
			event.preventDefault();
			if (selection.keys.length !== 1) return;
			if (selection.focus?.startsWith("folder:")) beginFolderRename(selection.focus.slice("folder:".length), fromTree);
			else if (selection.focus?.startsWith("asset:")) setRenamingAssetId(selection.focus.slice("asset:".length));
		} else if (mod && event.shiftKey && key === "n") {
			event.preventDefault();
			void createFolderIn(pasteDestination(selection, fromTree), fromTree);
		} else if (isLibraryTrashKey(event, mac)) {
			event.preventDefault();
			setError(null);
			void trashSelection(selection)
				.then((removed) => {
					if (removed) clearLibrarySelection();
				})
				.catch((cause) => {
					setError(cause instanceof Error ? cause.message : String(cause));
				});
		} else if (!mod && !event.altKey && event.shiftKey && isExtendKey(event.key)) {
			if (event.currentTarget instanceof HTMLElement) event.currentTarget.focus();
			event.preventDefault();
			pickRows((current, all) => extendSelection(current, all, event.key as "ArrowUp" | "ArrowDown" | "Home" | "End"), rows, fromTree);
		} else if (!mod && !event.altKey && !event.shiftKey && isTreeNavKey(event.key)) {
			if (event.currentTarget instanceof HTMLElement) event.currentTarget.focus();
			const cursor = cursorsForKeys(selection.focus ? [selection.focus] : [], library.assets)[0] ?? null;
			const motion = treeMotion(rows, cursor, event.key, folding);
			if (motion.type === "none") {
				event.preventDefault();
				return;
			}
			event.preventDefault();
			if (motion.type === "select") {
				if (motion.cursor.kind === "folder" && fromTree && iconMode) browseTo({ kind: "folder", path: motion.cursor.relativePath });
				else if (motion.cursor.kind === "folder") selectFolder(motion.cursor.relativePath);
				else selectAsset(motion.cursor.assetId);
			} else {
				toggleFolder(motion.relativePath);
			}
		}
	}

	async function renameAsset(asset: Asset, filename: string): Promise<void> {
		const sameLibrary = detailRequests.current.libraryGuard();
		setError(null);
		try {
			if (filename === asset.filename) return;
			await flushPendingSaves(asset.assetId);
			if (sameLibrary()) await window.loom.renameAsset(asset.assetId, filename);
		} catch (cause) {
			if (sameLibrary()) setError(cause instanceof Error ? cause.message : String(cause));
		} finally {
			if (sameLibrary()) setRenamingAssetId((current) => current === asset.assetId ? null : current);
		}
	}

	async function renameFolder(relativePath: string, name: string): Promise<void> {
		setError(null);
		try {
			const renamed = await window.loom.renameFolder(relativePath, name);
			const next = singleSelection(folderKey(renamed));
			setPicked(next);
			if (iconMode && renamingFolder?.view === "tree") setTreePicked(next);
		} catch (cause) {
			setError(cause instanceof Error ? cause.message : String(cause));
		} finally {
			setRenamingFolder(null);
		}
	}

	async function describeSelected(indexAfter = false): Promise<void> {
		if (!viewedAssetId) return;
		const assetId = viewedAssetId;
		const current = detailRequests.current.request("describe-action", assetId);
		setDescribing(true);
		setError(null);
		try {
			let described = false;
			let suggestedTags: string[] = [];
			if (viewedAsset?.type === "video") {
				const status = await window.loom.describeVideo(assetId);
				suggestedTags = status.description?.tags ?? [];
				described = status.status === "ready" && !status.stale;
				if (current()) setVideoVlm(status);
			} else if (viewedAsset?.type === "audio") {
				const status = await window.loom.describeAudio(assetId);
				suggestedTags = status.description?.tags ?? [];
				described = status.status === "ready" && !status.stale;
				if (current()) setAudioWriteup(status);
			} else {
				const status = await window.loom.describeImage(assetId);
				suggestedTags = status.description?.tags ?? [];
				described = status.status === "ready" && !status.stale;
				if (current()) setImageVlm(status);
			}
			if (autoTagDescriptions && described && current()) {
				// Tag failure must not discard the description or prevent indexing.
				try { await addSuggestedTags(suggestedTags); }
				catch { /* addSuggestedTags reports the error and keeps successful additions */ }
			}
			if (indexAfter && described && current()) {
				setDescribing(false);
				setEmbedding(true);
				const status = await window.loom.embedAsset(assetId);
				if (current()) setTextEmbed(status);
			} else if (current()) {
				readDetail("text_embed", assetId, () => window.loom.getTextEmbedStatus(assetId), setTextEmbed);
			}
		} catch (cause) {
			if (current()) setError(cause instanceof Error ? cause.message : String(cause));
		} finally {
			if (current()) {
				setDescribing(false);
				if (indexAfter) setEmbedding(false);
			}
		}
	}

	async function embedSelected(force = false): Promise<void> {
		if (!viewedAssetId) return;
		const assetId = viewedAssetId;
		const current = detailRequests.current.request("embed-action", assetId);
		setEmbedding(true);
		setError(null);
		try {
			const status = await window.loom.embedAsset(assetId, force);
			if (current()) setTextEmbed(status);
		} catch (cause) {
			if (current()) setError(cause instanceof Error ? cause.message : String(cause));
		} finally {
			if (current()) setEmbedding(false);
		}
	}

	async function addSuggestedTags(names: string[]): Promise<void> {
		if (!viewedAssetId) return;
		const assetId = viewedAssetId;
		const current = detailRequests.current.request("suggested-tags", assetId);
		setError(null);
		try {
			for (const name of names) {
				if (!current()) return;
				await window.loom.addAssetTag(assetId, name);
			}
		} catch (cause) {
			if (current()) setError(cause instanceof Error ? cause.message : String(cause));
			throw cause;
		}
	}

	async function addTag(assetId: string, name: string): Promise<void> {
		setError(null);
		try {
			await window.loom.addAssetTag(assetId, name);
		} catch (cause) {
			setError(cause instanceof Error ? cause.message : String(cause));
			throw cause;
		}
	}

	async function removeTag(assetId: string, tagId: string): Promise<void> {
		setError(null);
		try {
			await window.loom.removeAssetTag(assetId, tagId);
		} catch (cause) {
			setError(cause instanceof Error ? cause.message : String(cause));
			throw cause;
		}
	}

	async function createProperty(name: string, type: PropertyType): Promise<void> {
		setError(null);
		try {
			const property = await window.loom.createProperty(name, type);
			setProperties((current) => sortProperties([...current, property]));
		} catch (cause) {
			setError(cause instanceof Error ? cause.message : String(cause));
			throw cause;
		}
	}

	async function updateProperty(propertyId: string, name: string, type: PropertyType): Promise<void> {
		setError(null);
		try {
			const property = await window.loom.updateProperty(propertyId, name, type);
			setProperties((current) => sortProperties(
				current.map((item) => item.propertyId === propertyId ? property : item),
			));
		} catch (cause) {
			setError(cause instanceof Error ? cause.message : String(cause));
			throw cause;
		}
	}

	async function removeProperty(propertyId: string): Promise<void> {
		setError(null);
		try {
			await window.loom.removeProperty(propertyId);
			setProperties((current) => current.filter((property) => property.propertyId !== propertyId));
			setPropertyValues((current) => current.filter((value) => value.propertyId !== propertyId));
		} catch (cause) {
			setError(cause instanceof Error ? cause.message : String(cause));
			throw cause;
		}
	}

	async function setPropertyValue(
		assetId: string,
		propertyId: string,
		value: PropertyValue,
	): Promise<void> {
		setError(null);
		try {
			const saved = await window.loom.setAssetProperty(assetId, propertyId, value);
			setPropertyValues((current) => [
				...current.filter((item) => item.assetId !== assetId || item.propertyId !== propertyId),
				saved,
			]);
		} catch (cause) {
			setError(cause instanceof Error ? cause.message : String(cause));
			throw cause;
		}
	}

	async function removePropertyValue(assetId: string, propertyId: string): Promise<void> {
		setError(null);
		try {
			await window.loom.removeAssetProperty(assetId, propertyId);
			setPropertyValues((current) =>
				current.filter((item) => item.assetId !== assetId || item.propertyId !== propertyId),
			);
		} catch (cause) {
			setError(cause instanceof Error ? cause.message : String(cause));
			throw cause;
		}
	}

	async function openLibrary(open = window.loom.openLibrary): Promise<void> {
		setOpening(true);
		setError(null);
		try {
			await flushPendingSaves();
			const snapshot = await open();
			if (snapshot) {
				setLibrary(snapshot);
				clearLibrarySelection();
				setRenamingAssetId(null);
				setRenamingFolder(null);
				setCutItems(null);
				resetCollapsedFolders(snapshot.rootPath, snapshot.folders);
				const propertySnapshot = await window.loom.getPropertySnapshot();
				setProperties(propertySnapshot.properties);
				setPropertyValues(propertySnapshot.values);
				setGraphEdges(await window.loom.listGraphRelations());
			}
		} catch (cause) {
			setError(cause instanceof Error ? cause.message : String(cause));
		} finally {
			setOpening(false);
		}
	}

	function renderWindowBar(actions?: React.ReactNode): React.JSX.Element {
		return (
			<header className={`window-bar overlay${windows ? " windows" : ""}${fullscreen ? " fullscreen" : ""}`}>
				{actions}
				<div className="window-drag-space" aria-hidden="true" />
				{windows && !fullscreen && <WindowCaptionControls />}
			</header>
		);
	}

	if (!endpoint) {
		const loading = <div className="loading">{error ?? t.app.connecting}</div>;
		return windows ? <div className="app">{renderWindowBar()}{loading}</div> : loading;
	}

	const panelsCollapsed = panels.panelsCollapsed;
	const docked = panels.hasRegion("dock");
	const bottom = panels.hasRegion("bottom");
	const beside = panels.hasRegion("beside");
	const above = panels.hasRegion("above");
	const collapseOnBottom = !panelsCollapsed && !docked && !beside && bottom;
	const collapseOnAbove = !panelsCollapsed && !docked && !beside && !bottom && above;

	const welcome = (
		<div
			className={`welcome${welcomeDrop ? " drop-ready" : ""}`}
			onDragOver={(event) => {
				if (!library.rootPath || !hasLibraryDrag(event.dataTransfer)) return;
				event.preventDefault();
				event.dataTransfer.dropEffect = "copy";
				if (!welcomeDrop) setWelcomeDrop(true);
			}}
			onDragLeave={(event) => {
				if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setWelcomeDrop(false);
			}}
			onDrop={(event) => {
				if (!library.rootPath || !hasLibraryDrag(event.dataTransfer)) return;
				event.preventDefault();
				setWelcomeDrop(false);
				const ids = draggedAssetIds(readLibraryDrag(event.dataTransfer) ?? null);
				endLibraryDrag();
				openDroppedFiles(ids, null);
			}}
		>
			<div className="welcome-mark">L</div>
			<h1>{library.rootPath ? t.app.chooseAsset : t.app.openWorkspace}</h1>
			<p>
				{library.rootPath
					? t.app.selectFile
					: t.app.filesStayLocal}
			</p>
			{!library.rootPath && (
				<button className="primary-button" type="button" onClick={() => void openLibrary()} disabled={opening}>
					{opening ? t.app.opening : t.app.openFolder}
				</button>
			)}
		</div>
	);

	function renderPreview(asset: Asset): React.JSX.Element {
		if (opening) return <div className="preview-loading" role="status">{t.app.opening}</div>;
		const favorite = library.favoriteAssetIds.includes(asset.assetId);
		const onToggleFavorite = () => void togglePreviewFavorite(asset);
		const onDelete = () => void trashPreviewed(asset.assetId);
		return (
			<AssetPreview
				key={`${libraryOpening}:${asset.assetId}`}
				asset={asset}
				assets={library.assets}
				documents={documents}
				editor={previewEditor(asset)}
				loadingExtensions={loadingExtensions}
				favorite={favorite}
				onToggleFavorite={onToggleFavorite}
				onDelete={onDelete}
				onGraded={selectAsset}
				onOpenAsset={openReference}
				onAddToChat={attachToChat}
				registerDocument={navigation.registerDocument}
				documentPositions={iconMode ? undefined : documentPositions}
				gradeHost={gradeHost}
				outlineHost={outlineHost}
				grading={grading && asset.assetId === viewedAssetId}
				actions={(
					<PreviewActions
						canGrade={gradeable && asset.assetId === viewedAssetId}
						grading={grading && asset.assetId === viewedAssetId}
						leaveVideo={asset.type === "video"}
						favorite={favorite}
						onGrade={() => {
							setGradingAssetId(asset.assetId);
							panels.focus("grade");
						}}
						onLeaveGrade={() => setGradingAssetId(null)}
						onToggleFavorite={onToggleFavorite}
						onDelete={onDelete}
					/>
				)}
			/>
		);
	}

	function renderCanvas(asset: Asset): React.JSX.Element {
		return (
			<div className="canvas-workbench" key={asset.assetId}>
				<Suspense fallback={<div className="loading" role="status">{t.common.loading}</div>}>
					<CanvasEditor asset={asset} assets={library.assets}
						playbackPositions={canvasPlaybackPositions}
						onError={setError}
						onLocate={locateCanvasAsset}
						onPreview={(target) => isCanvasFile(target.filename) ? selectAsset(target.assetId) : setCanvasPreviewId(target.assetId)} />
				</Suspense>
				{canvasPreview && !opening && <PreviewOverlay asset={canvasPreview} onClose={() => {
					void saveBeforeClosingDocument(canvasPreview.assetId).then((saved) => {
						if (saved) setCanvasPreviewId((current) => current === canvasPreview.assetId ? null : current);
					});
				}}>
					<AssetPreview key={`${libraryOpening}:${canvasPreview.assetId}`} asset={canvasPreview} assets={library.assets} documents={documents}
						editor={findEditorExtension(extensions, canvasPreview.filename)} loadingExtensions={loadingExtensions}
						onAddToChat={attachToChat}
						outlineHost={outlineHost}
						favorite={library.favoriteAssetIds.includes(canvasPreview.assetId)} onToggleFavorite={() => void togglePreviewFavorite(canvasPreview)} />
				</PreviewOverlay>}
			</div>
		);
	}

	const windowActions = (
		<>
			<LibraryOpenButton
				opening={opening}
				onOpen={() => void openLibrary()}
				onOpenRecent={(anchor) => openLibrary(() => window.loom.openRecentLibrary(anchor))}
			/>
			<SidebarToggle collapsed={libraryCollapsed} onToggle={toggleLibraryCollapsed} />
			<FileHistoryButtons mac={mac} canBack={navigation.canBack} canForward={navigation.canForward} move={moveHistory} />
		</>
	);
	// Icon mode has no file tabs, so the folder toolbar takes the title row and lines up with the panel tabs.
	const macIconTitle = macLayout && iconMode && workbenchView === "library" && library.rootPath !== null;
	const assetTabStrip = workbenchView === "library" && !iconMode && (
		<TabStrip
			tabs={tabs}
			assets={library.assets}
			onActivate={activateAssetTab}
			onLocate={locateAssetInTree}
			onClose={closeAssetTab}
			onContextMenu={(assetId) => void showAssetTabContextMenu(assetId)}
			onMove={(assetId, beforeId) => setTabs((current) => moveTab(current, assetId, beforeId))}
			onDropFiles={openDroppedFiles}
		/>
	);

	return (
		<div className="app">
				{status && (
					<div className={`status-toast${error ? " below" : ""}`} role="status">
						<span className="status-toast-spin" aria-hidden="true" />
						{status}
					</div>
				)}
				{sandboxNotice
					? <ErrorToast text={t.settings.sandboxDisabledAfterFailure(sandboxNotice.reason)} onDismiss={dismissSandboxNotice} autoDismiss={false} />
					: error && <ErrorToast text={error} onDismiss={() => setError(null)} />}
				{!macLayout && renderWindowBar(windowActions)}

				<div
					className={`shell${libraryCollapsed ? " library-collapsed" : ""}${docked ? "" : " side-hidden"}${bottom ? " has-bottom" : ""}${beside ? " has-beside" : ""}${above ? " has-above" : ""}${panelsCollapsed ? " panels-collapsed" : ""}${collapseOnBottom ? " panel-collapse-bottom" : ""}${collapseOnAbove ? " panel-collapse-above" : ""}${panels.dragDock ? " dock-target" : ""}${panels.lowerFrame ? " lower-target" : ""}${panels.joinFrame ? " join-target" : ""}${panels.spliceFrame ? " splice-target" : ""}${panels.dockSplitFrame ? " dock-split-target" : ""}${joinWindowCorners(panels.joinFrame, shellRef.current)}`}
					ref={shellRef}
					data-mac-windowed={macLayout && !fullscreen || undefined}
					data-mac-fullscreen={macLayout && fullscreen || undefined}
					style={{
						...shellStyle,
						...({ "--window-corner": windows || windowsPreview ? "8px" : "16px" } as CSSProperties),
						...(bottom ? { "--bottom-height": `${panels.bottomHeight}px` } : {}),
						...(above ? { "--above-height": `${panels.aboveHeight}px` } : {}),
						...(panels.dockSplitFrame ? {
							"--dock-split-x": `${panels.dockSplitFrame.x}px`,
							"--dock-split-y": `${panels.dockSplitFrame.y}px`,
							"--dock-split-w": `${panels.dockSplitFrame.width}px`,
							"--dock-split-h": `${panels.dockSplitFrame.height}px`,
						} : {}),
						...(panels.spliceFrame ? {
							"--splice-x": `${panels.spliceFrame.x}px`,
							"--splice-y": `${panels.spliceFrame.y}px`,
							"--splice-w": `${panels.spliceFrame.width}px`,
							"--splice-h": `${panels.spliceFrame.height}px`,
						} : {}),
						...(panels.lowerFrame ? {
							"--lower-x": `${panels.lowerFrame.x}px`,
							"--lower-y": `${panels.lowerFrame.y}px`,
							"--lower-w": `${panels.lowerFrame.width}px`,
							"--lower-h": `${panels.lowerFrame.height}px`,
						} : {}),
						...(panels.joinFrame ? {
							"--join-x": `${panels.joinFrame.x}px`,
							"--join-y": `${panels.joinFrame.y}px`,
							"--join-w": `${panels.joinFrame.width}px`,
							"--join-h": `${panels.joinFrame.height}px`,
						} : {}),
					}}
				>
					{macLayout && <div className="mac-window-actions">{windowActions}</div>}
					<LibrarySidebar
						library={library}
						display={display}
						reserveWindowControls={macLayout}
						footerActions={<>
							<SettingsButton onOpen={() => setSettingsOpen(true)} />
							<TracesButton onOpen={() => void window.loom.openDevTrace()} />
							<HelpButton onOpen={() => setHelpOpen(true)} />
						</>}
						location={location}
						onLocation={(next) => {
							// Only a real move reaches the effect above, so only then is there a mark to consume.
							if (next.kind === "folder" && !sameLocation(location, next)) treeClickedFolder.current = next.path;
							browseTo(next);
						}}
						workbenchView={workbenchView}
						onWorkbenchView={setWorkbenchView}
						selectedKeys={iconMode && !treeOwnsPick ? NO_KEYS : selectedKeys}
						focusKey={picked.focus}
						locateToken={picked}
						revealAssetRequest={revealAssetRequest}
						renamingAssetId={renamingAssetId}
						renamingFolder={renamingFolder?.view === "tree" ? renamingFolder.relativePath : null}
						collapsedFolders={collapsedFolders}
						cutAssetIds={cutItems?.assetIds ?? []}
						cutFolders={cutItems?.folders ?? []}
						selectionDrag={selectionDrag}
						onToggleFolder={toggleFolder}
						onSelectAsset={(assetId, mode, rows) => chooseTreeKey(assetKey(assetId), mode, rows)}
						onOpenAssetInTab={openAssetInNewTab}
						onSelectFolder={(relativePath, mode, rows) => chooseTreeKey(folderKey(relativePath), mode, rows)}
						onAssetContextMenu={(asset) => void showAssetContextMenu(asset)}
						onFolderContextMenu={(relativePath) => void showFolderContextMenu(relativePath, true)}
						onLibraryContextMenu={() => void showLibraryContextMenu("", true)}
						onRenameAsset={renameAsset}
						onRenameFolder={renameFolder}
						onCancelRename={cancelRename}
						onDropIntoFolder={(dest, item) => void dropLibraryItem(dest, item)}
						onDropFiles={(dest, files) => void dropExternalFiles(dest, files)}
						onKeyDown={(event, rows, folding) => onLibraryKeyDown(event, rows, folding, true)}
						collapsed={libraryCollapsed}
					/>

					<div
						className="resize-handle library-resize"
						role="separator"
						aria-label={t.app.resizeLibrary}
						aria-orientation="vertical"
						onPointerDown={(event) => beginResize("library", event)}
						onDoubleClick={resetLibraryWidth}
					/>

					<main className={`workbench${macIconTitle ? " mac-icon-title" : ""}`}>
						{macLayout && !macIconTitle ? (
							<header className="window-bar mac">
								{assetTabStrip}
								<div className="window-drag-space" aria-hidden="true" />
							</header>
						) : assetTabStrip}
						{workbenchView === "table" ? (
							<TableView
								assets={library.assets}
								properties={properties}
								propertyValues={propertyValues}
								selectedAssetId={selectedAssetId}
								canEditProperties={library.rootPath !== null}
								onCreateProperty={createProperty}
								onUpdateProperty={updateProperty}
								onRemoveProperty={removeProperty}
								onSetPropertyValue={setPropertyValue}
								onRemovePropertyValue={removePropertyValue}
								onSelectAsset={selectAssetForDetails}
								onOpenAsset={openAssetInLibrary}
							/>
						) : workbenchView === "graph" ? (
							<Suspense fallback={<div className="loading" role="status">{t.common.loading}</div>}>
								<GraphView
									assets={library.assets}
									edges={graphEdges}
									selectedAssetIds={selectedAssetIds}
									relationTypes={relationTypes}
									onSelectAsset={selectAssetForDetails}
									onOpenAsset={openAssetInLibrary}
									onBoxSelect={boxSelectAssets}
									onCreateRelation={createRelation}
									onRemoveRelation={removeRelation}
								/>
							</Suspense>
						) : activeCanvas ? (
							renderCanvas(activeCanvas)
						) : iconMode ? (
							library.rootPath ? (
								<FolderBrowser
									library={library}
									location={location}
									onLocation={browseTo}
									display={display}
									selection={picked}
									revealAssetRequest={revealAssetRequest}
									onSelection={setPicked}
									onSelect={(key, mode, rows) => setPicked((current) => pointerSelect(current, rows, key, mode))}
									renamingAssetId={renamingAssetId}
									renamingFolder={renamingFolder?.view === "browser" ? renamingFolder.relativePath : null}
								cutAssetIds={cutItems?.assetIds ?? []}
								cutFolders={cutItems?.folders ?? []}
									selectionDrag={selectionDrag}
									onOpenAsset={selectAsset}
									onAssetContextMenu={(asset) => void showAssetContextMenu(asset)}
									onFolderContextMenu={(relativePath) => void showFolderContextMenu(relativePath)}
									onLibraryContextMenu={() => void showLibraryContextMenu(browsedPath())}
									onRenameAsset={renameAsset}
									onRenameFolder={renameFolder}
									onCancelRename={cancelRename}
									onDropIntoFolder={(dest, item) => void dropLibraryItem(dest, item)}
									onDropFiles={(dest, files) => void dropExternalFiles(dest, files)}
									onKeyDown={onLibraryKeyDown}
								>
									{previewAsset ? (
										<PreviewOverlay asset={previewAsset} onClose={() => {
											void saveBeforeClosingDocument(previewAsset.assetId).then((saved) => {
												if (saved) setPreviewAssetId((current) => current === previewAsset.assetId ? null : current);
											});
										}}>
											{canvasIds.has(previewAsset.assetId) ? renderCanvas(previewAsset) : renderPreview(previewAsset)}
										</PreviewOverlay>
									) : null}
								</FolderBrowser>
							) : (
								welcome
							)
						) : viewedAsset ? (
							renderPreview(viewedAsset)
						) : (
							welcome
						)}
					</main>

					<PanelsToggle collapsed={panelsCollapsed} onToggle={panels.togglePanelsCollapsed} />

					{beside && (
						<div
							className="resize-handle beside-resize"
							role="separator"
							aria-label={t.app.resizeAgent}
							aria-orientation="vertical"
							onPointerDown={(event) => beginResize("beside", event)}
							onDoubleClick={resetBesideWidth}
						/>
					)}

					{docked && (
						<div
							className="resize-handle side-resize"
							role="separator"
							aria-label={t.app.resizeAgent}
							aria-orientation="vertical"
							onPointerDown={(event) => beginResize("side", event)}
							onDoubleClick={resetSideWidth}
						/>
					)}

					{above && (
						<div
							className="resize-handle row above-resize"
							role="separator"
							aria-label={t.app.resizeLower}
							aria-orientation="horizontal"
							onPointerDown={(event) => panels.beginAboveResize(event)}
						/>
					)}

					{bottom && (
						<div
							className="resize-handle row bottom-resize"
							role="separator"
							aria-label={t.app.resizeLower}
							aria-orientation="horizontal"
							onPointerDown={(event) => panels.beginBottomResize(event)}
						/>
					)}

					<PanelWorkspace layout={panels} panels={panelViews} />
				</div>
				{helpOpen && <HelpDialog onClose={() => setHelpOpen(false)} />}
				{settingsOpen && <Suspense fallback={null}><SettingsPage onClose={() => setSettingsOpen(false)} /></Suspense>}
		</div>
	);
}
