import { createHash, randomUUID } from "node:crypto";
import { readFile, rename, rm, writeFile } from "node:fs/promises";

const filename = "GeneralUser-GS.v2.0.3.sf3";
const source = `https://raw.githubusercontent.com/CoderLine/alphaTab/0555b397dc7e93a6b54b02adb0f33ad706c89eab/website/static/files/soundfonts/${filename}`;
const directory = new URL("./soundfont/", import.meta.url);
const destination = new URL(filename, directory);
const expectedHash = "8af5fb6a798e87239c8d8cbb2a1a96de6dcf8b5a66c7af7b428b279ed3871920";

function matchesChecksum(bytes) {
	return createHash("sha256").update(bytes).digest("hex") === expectedHash;
}

const cached = await readFile(destination).catch((error) => {
	if (error.code !== "ENOENT") throw error;
});
if (!cached || !matchesChecksum(cached)) {
	const response = await fetch(source, { signal: AbortSignal.timeout(120_000) });
	if (!response.ok) throw new Error(`SoundFont download failed (HTTP ${response.status}): ${source}`);
	const bytes = Buffer.from(await response.arrayBuffer());
	if (!matchesChecksum(bytes)) throw new Error(`SoundFont checksum mismatch: ${filename}`);

	const pending = new URL(`.${filename}.${randomUUID()}.tmp`, directory);
	try {
		await writeFile(pending, bytes);
		await rename(pending, destination);
	} finally {
		await rm(pending, { force: true });
	}
}
