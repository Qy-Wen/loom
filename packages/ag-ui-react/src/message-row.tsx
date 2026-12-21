import { memo, useEffect, useRef, useState, type ReactNode } from "react";

export const MessageRow = memo(function MessageRow({ role, text, copyLabel, copiedLabel, actions, children }: {
	role: "user" | "assistant";
	text: string;
	copyLabel: string;
	copiedLabel: string;
	actions?: ReactNode;
	children: ReactNode;
}) {
	const [copied, setCopied] = useState(false);
	const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
	const attempt = useRef(0);

	useEffect(() => () => { attempt.current++; clearTimeout(timer.current); }, []);

	async function copy() {
		const current = ++attempt.current;
		try { await navigator.clipboard.writeText(text); }
		catch { return; }
		if (current !== attempt.current) return;
		clearTimeout(timer.current);
		setCopied(true);
		timer.current = setTimeout(() => setCopied(false), 1600);
	}

	const label = copied ? copiedLabel : copyLabel;
	return <article className={`agui-chat-message agui-chat-${role}`} data-testid={`chat-${role}-message`}>
		{role === "user" ? <div className="agui-chat-bubble">{children}</div> : children}
		<div className="agui-chat-toolbar" data-testid={`chat-${role}-toolbar`}>
			<button type="button" aria-label={label} data-tooltip={label} data-testid={role === "user" ? "chat-user-copy-button" : "chat-copy-button"} onClick={() => void copy()}>
				<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
					{copied ? <path d="m5 12 4 4L19 6" /> : <>
						<rect x="8" y="8" width="12" height="12" rx="2" /><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h2" />
					</>}
				</svg>
			</button>
			{actions}
		</div>
	</article>;
});

export const ReasoningRow = memo(function ReasoningRow({ label, content, renderContent }: {
	label: string;
	content: string;
	renderContent: (content: string) => ReactNode;
}) {
	const [open, setOpen] = useState(false);
	return <div className="agui-chat-reasoning">
		<button type="button" aria-expanded={open} onClick={() => setOpen((value) => !value)}>{label}<span aria-hidden="true">›</span></button>
		{open && renderContent(content)}
	</div>;
});
