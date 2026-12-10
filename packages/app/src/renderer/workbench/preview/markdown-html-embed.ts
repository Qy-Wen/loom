import type { HtmlPreviewMeasurement, HtmlPreviewSize } from "../../../shared/html-preview.ts";
import { createHtmlPreviewGuest } from "./html-preview-guest.ts";

const selector = ".markdown-embed-html[data-html-preview-src]";
const maximumViewport = { width: 4096, height: 8192 };
const recentSizes = new Map<string, { hostWidth: number; viewport: HtmlPreviewSize }>();

function defaultHeight(width: number): number {
	return Math.max(1, Math.round(width * 9 / 16));
}

function setAspectRatio(host: HTMLElement, { width, height }: HtmlPreviewSize): void {
	host.style.aspectRatio = height === defaultHeight(width) ? "" : `${width} / ${height}`;
}

function mountHtmlEmbed(host: HTMLElement, src: string, signal: AbortSignal): void {
	const guest = createHtmlPreviewGuest(host.ownerDocument, src, host.dataset.htmlPreviewTitle ?? "", true);
	const body = host.ownerDocument.body;
	let hostWidth = Math.max(1, host.clientWidth);
	const recent = recentSizes.get(src);
	let viewport = recent?.hostWidth === hostWidth ? recent.viewport : { width: hostWidth, height: defaultHeight(hostWidth) };
	let dragging = body.classList.contains("resizing-columns");
	let pendingMeasurement: HtmlPreviewMeasurement | undefined;
	const resize = new ResizeObserver(resizeViewport);
	const drag = new MutationObserver(() => {
		const next = body.classList.contains("resizing-columns");
		if (next === dragging) return;
		dragging = next;
		if (dragging) return;
		resizeViewport();
		if (!pendingMeasurement) return;
		const measurement = pendingMeasurement;
		pendingMeasurement = undefined;
		applyMeasurement(measurement);
	});
	function scaleGuest() {
		const width = host.clientWidth;
		const scale = Math.min(width / viewport.width, host.clientHeight / viewport.height);
		guest.style.scale = String(scale);
		guest.style.left = `${(width - viewport.width * scale) / 2}px`;
	}
	function resizeViewport() {
		const width = host.clientWidth;
		// Scale the current frame while the divider moves, then reflow the guest on release.
		if (dragging || !width || width === hostWidth) return scaleGuest();
		// Keep a wider layout if the guest previously expanded to fit horizontal overflow.
		const layoutWidth = viewport.width > hostWidth ? Math.max(width, viewport.width) : width;
		hostWidth = width;
		if (layoutWidth === viewport.width) return scaleGuest();
		// Preserve the frame's proportions until the guest has measured its new layout.
		const scaledHeight = Math.round(viewport.height * layoutWidth / viewport.width);
		const layoutHeight = Math.min(maximumViewport.height, Math.max(defaultHeight(layoutWidth), scaledHeight));
		viewport = { width: layoutWidth, height: layoutHeight };
		updateViewport();
	}
	function updateViewport() {
		setAspectRatio(host, viewport);
		guest.style.inlineSize = `${viewport.width}px`;
		guest.style.blockSize = `${viewport.height}px`;
		scaleGuest();
	}
	function applyMeasurement({ width, height, viewportWidth, viewportHeight, unstable }: HtmlPreviewMeasurement) {
		if (!unstable && (viewportWidth !== viewport.width || viewportHeight !== viewport.height)) return;
		if (unstable || width > maximumViewport.width || height > maximumViewport.height) {
			// Fall back to the guest's scrollable viewport when its layout cannot converge or fit.
			stopFitting();
			recentSizes.delete(src);
			host.style.removeProperty("aspect-ratio");
			guest.style.cssText = "";
			return;
		}
		const layoutWidth = Math.max(hostWidth, width);
		viewport = { width: layoutWidth, height: Math.max(defaultHeight(layoutWidth), height) };
		updateViewport();
		recentSizes.delete(src);
		recentSizes.set(src, { hostWidth, viewport });
		if (recentSizes.size > 64) recentSizes.delete(recentSizes.keys().next().value!);
	}
	function onSize(event: Electron.IpcMessageEvent) {
		if (event.channel !== "html-preview-size") return;
		const size: HtmlPreviewMeasurement | undefined = event.args[0];
		if (!size || !Number.isFinite(size.width) || !Number.isFinite(size.height)) return;
		if (dragging) pendingMeasurement = size;
		else applyMeasurement(size);
	}
	function stopFitting() {
		guest.removeEventListener("ipc-message", onSize);
		resize.disconnect();
		drag.disconnect();
	}
	guest.addEventListener("ipc-message", onSize);
	updateViewport();
	host.append(guest);
	resize.observe(host);
	drag.observe(body, { attributes: true, attributeFilter: ["class"] });
	signal.addEventListener("abort", stopFitting, { once: true });
}

/** Start each guest on its first visible frame and keep it alive while the embed is mounted. */
export function observeHtmlEmbeds(root: HTMLElement, signal: AbortSignal): void {
	const hosts = root.querySelectorAll<HTMLElement>(selector);
	if (!hosts.length || signal.aborted) return;
	const observer = new IntersectionObserver((entries) => {
		if (signal.aborted) return;
		for (const entry of entries) {
			if (!entry.isIntersecting || !entry.target.isConnected) continue;
			const host = entry.target as HTMLElement;
			observer.unobserve(host);
			if (!host.firstElementChild) mountHtmlEmbed(host, host.dataset.htmlPreviewSrc!, signal);
		}
	});
	for (const host of hosts) {
		const size = recentSizes.get(host.dataset.htmlPreviewSrc!);
		if (size) setAspectRatio(host, size.viewport);
		observer.observe(host);
	}
	signal.addEventListener("abort", () => {
		observer.disconnect();
		hosts.forEach((host) => host.replaceChildren());
	}, { once: true });
}
