import { createHash } from "node:crypto";
import { session, webContents, type Session, type WebContents, type WebPreferences } from "electron";
import type { LocalCore } from "@loom/core";
import { HTML_PREVIEW_FIT_PARAM, HTML_PREVIEW_PARTITION, HTML_PREVIEW_SCHEME } from "../../shared/html-preview.ts";
import { TEXT_FILE_EDIT_LIMIT_BYTES } from "../../shared/text-file.ts";
import sizePreload from "../../preload/html-preview-size.cjs?asset";
import type { TextFileStore } from "../storage/text-file.ts";

const policy = "sandbox allow-scripts allow-same-origin; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; base-uri 'none'; form-action 'none'";
const assetIdPattern = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;

function storagePartition(root: string, assetId: string): string {
	const key = createHash("sha256").update(JSON.stringify([root, assetId])).digest("hex");
	return `persist:loom-html-${key}`;
}

function previewAssetId(raw: string): string | undefined {
	const url = URL.parse(raw);
	if (!url || url.protocol !== `${HTML_PREVIEW_SCHEME}:` || url.host !== "asset" || url.username || url.password) return;
	const id = url.pathname.slice(1);
	return assetIdPattern.test(id) ? id : undefined;
}

function isMidiPermission(permission: string): boolean {
	// Chromium reports ordinary Web MIDI requests as midiSysex when BlockMidiByDefault is enabled.
	return permission === "midi" || permission === "midiSysex";
}

export function allowHtmlPreview(core: LocalCore, files: TextFileStore, confirmMidi: (guest: WebContents, path: string) => Promise<boolean>) {
	const sessions = new Map<string, Session>();

	function getSession(partition: string, root: string, assetId: string): Session {
		const existing = sessions.get(partition);
		if (existing) return existing;
		// Each persistent partition serves exactly one document, even though all previews use the same URL host.
		const isolated = session.fromPartition(partition, { cache: false });
		const midiDecisions = new WeakMap<WebContents, Promise<boolean>>();
		const midiAllowed = new WeakSet<WebContents>();
		function isPreviewFrame(guest: WebContents, details: { isMainFrame: boolean; requestingUrl?: string }): boolean {
			if (guest.isDestroyed() || guest.getType() !== "webview" || !details.isMainFrame
				|| previewAssetId(guest.getURL()) !== assetId
				|| previewAssetId(details.requestingUrl ?? guest.getURL()) !== assetId) return false;
			try { return core.getLibraryRoot() === root; } catch { return false; }
		}
		isolated.setPermissionCheckHandler((guest, permission, _origin, details) =>
			isMidiPermission(permission) && !!guest && midiAllowed.has(guest) && isPreviewFrame(guest, details));
		isolated.setPermissionRequestHandler((guest, permission, callback, details) => {
			if (!isMidiPermission(permission) || !isPreviewFrame(guest, details)) return callback(false);
			let decision = midiDecisions.get(guest);
			if (!decision) {
				// Repeated requests share one decision for the lifetime of this preview.
				decision = core.runLibraryTask(() => core.getAsset(assetId)).then((asset) =>
					asset && isPreviewFrame(guest, details) ? confirmMidi(guest, asset.relativePath) : false,
				).catch(() => false);
				midiDecisions.set(guest, decision);
			}
			void decision.then((allowed) => {
				const grant = allowed && isPreviewFrame(guest, details);
				if (grant) midiAllowed.add(guest);
				callback(grant);
			});
		});
		isolated.setDevicePermissionHandler(() => false);
		isolated.on("will-download", (event) => event.preventDefault());
		isolated.enableNetworkEmulation({ offline: true });
		isolated.webRequest.onBeforeRequest(({ url, resourceType, webContentsId }, callback) => {
			const guest = webContentsId === undefined ? undefined : webContents.fromId(webContentsId);
			const previewDocument = resourceType === "mainFrame" && guest?.getType() === "webview" && previewAssetId(url) === assetId;
			callback({ cancel: !previewDocument && !url.startsWith("data:") });
		});
		isolated.protocol.handle(HTML_PREVIEW_SCHEME, async ({ url }) => {
			if (previewAssetId(url) !== assetId) return new Response(null, { status: 404 });
			try {
				const html = await core.runLibraryTask(async () => {
					if (root !== core.getLibraryRoot()) throw new Error("The preview's library is no longer open");
					return (await files.read(assetId, TEXT_FILE_EDIT_LIMIT_BYTES)).text;
				});
				return new Response(html, { headers: {
					"Content-Security-Policy": policy,
					"Content-Type": "text/html; charset=utf-8",
					"Cache-Control": "no-store",
					"X-DNS-Prefetch-Control": "off",
				} });
			} catch (error) {
				return new Response(error instanceof Error ? error.message : "Failed to load HTML preview", {
					status: 422, headers: { "Content-Type": "text/plain; charset=utf-8", "Content-Security-Policy": "sandbox" },
				});
			}
		});
		sessions.set(partition, isolated);
		return isolated;
	}

	return (preferences: WebPreferences, params: Record<string, string>): boolean => {
		const assetId = previewAssetId(params.src);
		if (params.partition !== HTML_PREVIEW_PARTITION || !assetId) return false;
		let root: string;
		try { root = core.getLibraryRoot(); } catch { return false; }
		const partition = storagePartition(root, assetId);
		// The embedder supplies the document URL. The main process supplies every preference.
		for (const key of Object.keys(preferences) as (keyof WebPreferences)[]) delete preferences[key];
		Object.assign(preferences, {
			session: getSession(partition, root, assetId),
			partition,
			sandbox: true,
			contextIsolation: true,
			nodeIntegration: false,
			webSecurity: true,
		} satisfies WebPreferences);
		if (new URL(params.src).searchParams.has(HTML_PREVIEW_FIT_PARAM)) preferences.preload = sizePreload;
		delete params.httpreferrer;
		delete params.useragent;
		return true;
	};
}

export function guardPreviewGuest(contents: WebContents): void {
	contents.setWebRTCIPHandlingPolicy("disable_non_proxied_udp");
	contents.setWindowOpenHandler(() => ({ action: "deny" }));
	contents.on("will-frame-navigate", (event) => event.preventDefault());
	contents.on("will-redirect", (event) => event.preventDefault());
}
