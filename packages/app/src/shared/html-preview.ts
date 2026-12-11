export const HTML_PREVIEW_SCHEME = "loom-html-preview";
export const HTML_PREVIEW_PARTITION = "loom-interactive-html";
export const HTML_PREVIEW_FIT_PARAM = "fit-document";

export interface HtmlPreviewSize {
	width: number;
	height: number;
}

export interface HtmlPreviewMeasurement extends HtmlPreviewSize {
	viewportWidth: number;
	viewportHeight: number;
	unstable: boolean;
	canScrollInWindow: boolean;
	scrollWindow: boolean;
}
