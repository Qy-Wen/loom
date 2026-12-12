import { useState } from "react";
import { refreshEditorExtensions, useEditorExtensions } from "../editor-extensions.ts";
import { useLocale } from "../locale.tsx";
import { flushPendingSaves } from "../workbench/pending-saves.ts";

export function SettingsEditors(): React.JSX.Element {
	const { t, language } = useLocale();
	const { extensions, error: listError } = useEditorExtensions();
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string>();
	const labels = t.editorExtensions;

	async function change(operation: () => Promise<void>): Promise<void> {
		setBusy(true);
		setError(undefined);
		try {
			await flushPendingSaves().catch(() => { throw new Error(labels.pendingSave); });
			await operation();
			await refreshEditorExtensions();
		} catch (cause) {
			setError(cause instanceof Error && cause.message === labels.pendingSave ? labels.pendingSave : labels.manageFailed);
		} finally {
			setBusy(false);
		}
	}

	return (
		<>
			{(error || listError) && <div className="session-error" role="alert">{error ?? labels.manageFailed}</div>}
			<button className="settings-button" type="button" disabled={busy} onClick={() => void change(async () => {
				const result = await window.loom.installEditorExtension();
				if (result.status === "invalid") setError(labels.installFailed);
			})}>{labels.install}</button>
			{extensions.length === 0 && !listError && <p className="settings-lead">{labels.empty}</p>}
			{extensions.length > 0 && <ul className="settings-editor-extensions">
				{extensions.map((extension) => <li key={extension.id}>
					<div>
						<strong>{extension.name[language]}</strong>
						<p className="settings-lead">{extension.id} · {extension.version} · {extension.extensions.map((suffix) => `.${suffix}`).join(", ")}</p>
					</div>
					<button className="settings-button" type="button" disabled={busy} onClick={() => void change(() =>
						window.loom.removeEditorExtension(extension.id))}>{t.common.remove}</button>
				</li>)}
			</ul>}
		</>
	);
}
