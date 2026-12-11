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
	const frame = host.ownerDocument.createElement("span");
	frame.className = "markdown-html-viewport";
	const scrollWindow = host.ownerDocument.createElement("span");
	scrollWindow.className = "markdown-html-window";
	const scrollport = host.closest(".markdown-canvas-card") ? null : host.closest<HTMLElement>(".markdown-note-embed-content, .cm-scroller");
	const body = host.ownerDocument.body;
	let hostWidth = Math.max(1, host.clientWidth);
	const recent = recentSizes.get(src);
	let viewport = recent?.hostWidth === hostWidth ? recent.viewport : { width: hostWidth, height: defaultHeight(hostWidth) };
	let dragging = body.classList.contains("resizing-columns");
	let pendingMeasurement: HtmlPreviewMeasurement | undefined;
	let windowHeight: number | undefined;
	let windowAllowed = false;
	let windowChecked = false;
	let windowRejected = false;
	let scrollFrame = 0;
	let lastOffset: number | undefined;
	const resize = new ResizeObserver(resizeViewport);
	const resizeScrollport = new ResizeObserver(updateScrollWindow);
	const drag = new MutationObserver(() => {
		const next = body.classList.contains("resizing-columns");
		if (next === dragging) return;
		dragging = next;
		if (dragging) return updateScrollWindow();
		resizeViewport();
		updateScrollWindow();
		if (!pendingMeasurement) return;
		const measurement = pendingMeasurement;
		pendingMeasurement = undefined;
		applyMeasurement(measurement);
	});
	function resizeViewport() {
		const width = host.clientWidth;
		// Scale the current frame while the divider moves, then reflow the guest on release.
		if (dragging || !width || width === hostWidth) return;
		// Keep a wider layout if the guest previously expanded to fit horizontal overflow.
		const layoutWidth = viewport.width > hostWidth ? Math.max(width, viewport.width) : width;
		hostWidth = width;
		if (layoutWidth === viewport.width) return updateScrollWindow();
		windowAllowed = false;
		windowRejected = false;
		// Preserve the frame's proportions until the guest has measured its new layout.
		const scaledHeight = Math.round(viewport.height * layoutWidth / viewport.width);
		const layoutHeight = Math.min(maximumViewport.height, Math.max(defaultHeight(layoutWidth), scaledHeight));
		viewport = { width: layoutWidth, height: layoutHeight };
		updateViewport();
	}
	function updateViewport() {
		setAspectRatio(host, viewport);
		frame.style.setProperty("--html-preview-width", `${viewport.width}px`);
		frame.style.setProperty("--html-preview-height", `${viewport.height}px`);
		updateScrollWindow();
	}
	function updateScrollWindow() {
		if (!scrollport) return;
		const scale = Math.min(host.clientWidth / viewport.width, host.clientHeight / viewport.height);
		const limit = scale && scrollport.clientHeight ? Math.ceil(scrollport.clientHeight / scale) : viewport.height;
		const next = windowAllowed && !windowRejected && !dragging && limit < viewport.height ? limit : undefined;
		if (next === windowHeight) return;
		const wasWindowed = windowHeight !== undefined;
		windowHeight = next;
		windowChecked = false;
		lastOffset = undefined;
		host.classList.toggle("markdown-html-windowed", next !== undefined);
		if (next === undefined) {
			frame.style.removeProperty("--html-preview-window-height");
			if (wasWindowed) void guest.send("html-preview-scroll-window", null).catch(() => {});
		} else {
			frame.style.setProperty("--html-preview-scroll-padding", getComputedStyle(scrollport).paddingBlockStart);
			frame.style.setProperty("--html-preview-window-height", `${next}px`);
			queueScroll();
		}
	}
	function scrollScale() {
		return guest.getBoundingClientRect().width / viewport.width;
	}
	function windowOffset() {
		return scrollWindow.getBoundingClientRect().top - frame.getBoundingClientRect().top;
	}
	function queueScroll() {
		if (windowHeight === undefined || scrollFrame) return;
		scrollFrame = requestAnimationFrame(() => {
			scrollFrame = 0;
			if (windowHeight === undefined || signal.aborted) return;
			const scale = scrollScale();
			if (scale <= 0) return;
			const offset = Math.max(0, Math.round(windowOffset() / scale));
			if (offset === lastOffset) return;
			lastOffset = offset;
			void guest.send("html-preview-scroll-window", offset).catch(() => {});
		});
	}
	function applyMeasurement(size: HtmlPreviewMeasurement) {
		const { width, height, viewportWidth, viewportHeight, unstable, canScrollInWindow } = size;
		const isWindowed = windowHeight !== undefined;
		if (!unstable && (viewportWidth !== viewport.width || viewportHeight !== (windowHeight ?? viewport.height) || (size.scrollWindow === true) !== isWindowed)) return;
		if (unstable || width > maximumViewport.width || height > maximumViewport.height) {
			// Fall back to the guest's scrollable viewport when its layout cannot converge or fit.
			stopFitting();
			recentSizes.delete(src);
			host.style.removeProperty("aspect-ratio");
			frame.style.cssText = "";
			return;
		}
		const layoutWidth = Math.max(hostWidth, width);
		const layoutHeight = Math.max(defaultHeight(layoutWidth), height);
		const sameSize = layoutWidth === viewport.width && layoutHeight === viewport.height;
		if (isWindowed && !windowChecked && !sameSize) {
			// A scripted resize can change layout even when the styles are independent of viewport height.
			windowRejected = true;
			updateScrollWindow();
			return;
		}
		windowChecked = isWindowed;
		windowAllowed = canScrollInWindow === true && (isWindowed || sameSize);
		viewport = { width: layoutWidth, height: layoutHeight };
		updateViewport();
		recentSizes.delete(src);
		recentSizes.set(src, { hostWidth, viewport });
		if (recentSizes.size > 64) recentSizes.delete(recentSizes.keys().next().value!);
	}
	function onGuestMessage(event: Electron.IpcMessageEvent) {
		if (event.channel === "html-preview-scroll-offset") {
			const offset = event.args[0];
			if (windowHeight !== undefined && scrollport && Number.isFinite(offset)) {
				scrollport.scrollTop += offset * scrollScale() - windowOffset();
			}
			return;
		}
		if (event.channel !== "html-preview-size") return;
		const size: HtmlPreviewMeasurement | undefined = event.args[0];
		if (!size || !Number.isFinite(size.width) || !Number.isFinite(size.height)) return;
		if (dragging) pendingMeasurement = size;
		else applyMeasurement(size);
	}
	function stopFitting() {
		guest.removeEventListener("ipc-message", onGuestMessage);
		resize.disconnect();
		resizeScrollport.disconnect();
		drag.disconnect();
		scrollport?.removeEventListener("scroll", queueScroll);
		cancelAnimationFrame(scrollFrame);
		windowAllowed = false;
		if (!signal.aborted) updateScrollWindow();
	}
	guest.addEventListener("ipc-message", onGuestMessage);
	updateViewport();
	scrollWindow.append(guest);
	frame.append(scrollWindow);
	host.append(frame);
	resize.observe(host);
	drag.observe(body, { attributes: true, attributeFilter: ["class"] });
	if (scrollport) {
		scrollport.addEventListener("scroll", queueScroll, { passive: true });
		resizeScrollport.observe(scrollport);
	}
	signal.addEventListener("abort", stopFitting, { once: true });
}

/** Give the guest time to lay out before it crosses the edge of the scrollport. */
export function observeHtmlEmbeds(root: HTMLElement, signal: AbortSignal): void {
	const hosts = root.querySelectorAll<HTMLElement>(selector);
	if (!hosts.length || signal.aborted) return;
	const options = { root: null, scrollMargin: "240px 0px" };
	const observer = new IntersectionObserver((entries) => {
		if (signal.aborted) return;
		for (const entry of entries) {
			if (!entry.isIntersecting || !entry.target.isConnected) continue;
			const host = entry.target as HTMLElement;
			observer.unobserve(host);
			if (!host.firstElementChild) mountHtmlEmbed(host, host.dataset.htmlPreviewSrc!, signal);
		}
	}, options);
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
