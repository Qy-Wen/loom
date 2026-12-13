import * as esbuild from "esbuild";
import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const here = (path) => new URL(path, import.meta.url);
const dist = "node_modules/@coderline/alphatab/dist/";
const localResources = [
	"index.html", "editor.js", "editor.css",
	"soundfont/GeneralUser-GS.v2.0.3.sf3", "soundfont/LICENSE.txt",
];
const resources = [
	...localResources.map((path) => [path, path]),
	...["font/Bravura.woff2", "font/Bravura-OFL.txt"].map((path) => [path, dist + path]),
	// The entry, worker and worklet import these filenames even in the minified distribution.
	...["alphaTab", "alphaTab.core", "alphaTab.worker", "alphaTab.worklet"]
		.map((name) => [`${name}.mjs`, `${dist}${name}.min.mjs`]),
	["alphaTab-LICENSE.txt", "node_modules/@coderline/alphatab/LICENSE"],
	["spessasynth-LICENSE.txt", "node_modules/spessasynth_lib/LICENSE"],
	["spessasynth-core-LICENSE.txt", "node_modules/spessasynth_core/LICENSE"],
	["stb-vorbis-LICENSE.txt", "node_modules/stb-vorbis/LICENSE"],
	["fflate-LICENSE.txt", "node_modules/fflate/LICENSE"],
];
const playback = await esbuild.build({
	stdin: {
		contents: `export { Sequencer, WorkletSynthesizer } from "spessasynth_lib";\n`,
		resolveDir: fileURLToPath(here("./")),
		sourcefile: "spessasynth.js",
	},
	bundle: true,
	format: "esm",
	platform: "browser",
	target: "es2022",
	write: false,
	legalComments: "none",
	logLevel: "warning",
});
const processor = (await readFile(here("node_modules/spessasynth_lib/dist/spessasynth_processor.min.js")))
	.toString("utf8")
	.replace(/\n?\/\/# sourceMappingURL=\S+\s*$/, "\n");
const files = Object.fromEntries(await Promise.all(resources.map(async ([path, source]) =>
	[path, (await readFile(here(source))).toString("base64")])));
files["spessasynth.mjs"] = Buffer.from(playback.outputFiles[0].contents).toString("base64");
files["spessasynth_processor.min.js"] = Buffer.from(processor).toString("base64");
const manifest = JSON.parse(await readFile(here("manifest.json"), "utf8"));
await writeFile(here("musicxml.loom-editor"), JSON.stringify({ manifest, files }));
