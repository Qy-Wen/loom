import * as alphaTab from "./alphaTab.mjs";

const viewport = document.querySelector("#viewport");
const score = document.querySelector("#score");
const status = document.querySelector("#status");
const speedPanel = document.querySelector("#speed");
const speedCaption = document.querySelector("#speed-caption");
const speedNumber = document.querySelector("#speed-percent");
const speedSlider = document.querySelector("#speed-range");
const metronomeIcon = "M8 21h8l-.9-2.2H8.9L8 21zm1.15-3.6h5.7L12 3.4 9.15 17.4z";
const messages = {
	en: {
		play: "Play", pause: "Pause", metronome: "Metronome", speed: "Playback speed",
		invalid: "This MusicXML score could not be loaded.",
	},
	"zh-CN": {
		play: "播放", pause: "暂停", metronome: "节拍器", speed: "播放速度",
		invalid: "无法加载这份 MusicXML 乐谱。",
	},
};

const parser = new DOMParser();
const encoder = new TextEncoder();
const resource = (path) => new URL(path, import.meta.url).href;
const api = new alphaTab.AlphaTabApi(score, {
	core: { fontDirectory: resource("./font/") },
	display: { resources: { secondaryGlyphColor: "#000000" } },
	notation: { elements: { scoreSubTitle: false } },
	player: {
		playerMode: alphaTab.PlayerMode.EnabledExternalMedia,
		scrollElement: viewport,
	},
});

let source;
let labels = messages.en;
let playing = false;
let playable = false;
let invalid = false;
let requestedScore;
let songGeneration = 0;
let songReady = false;
let synthReady = false;
let cursorReady = false;
let playback;
let songChain = Promise.resolve();
let clock = 0;
let metronomeOn = false;
let speedOpen = false;
let speedPercent = 100;
let writtenTempo = 0;
let beatsPerBar = 4;
let beatUnit = 1;
let nextBeatSongTime = 0;
let beatIndex = 0;
let metronomeTimer = 0;
let gridBpm = 0;
let displayedTempo = "";

function refreshLabels() {
	status.textContent = invalid ? labels.invalid : "";
	speedCaption.textContent = labels.speed;
}

function tempoText() {
	if (!requestedScore || invalid || !writtenTempo) return "♩ = —";
	return `♩ = ${Math.max(1, Math.round(quarterTempo() * speedPercent / 100))}`;
}

function quarterTempo() {
	const live = playing && playback ? playback.sequencer.currentTempo : 0;
	if (live > 0 && (Math.abs(live - 120) > 0.5 || Math.abs(writtenTempo - 120) <= 0.5)) return live;
	return writtenTempo;
}

function refreshTempo() {
	if (tempoText() !== displayedTempo) refreshToolbar();
}

function refreshPlayable() {
	playable = synthReady && songReady && cursorReady && !invalid;
	refreshToolbar();
}

function refreshToolbar() {
	const tempo = tempoText();
	displayedTempo = tempo;
	const copy = (language, key) => messages[language][key];
	window.loomEditor.setToolbar([
		{ command: "favorite" },
		{
			id: "playback",
			label: { en: copy("en", playing ? "pause" : "play"), "zh-CN": copy("zh-CN", playing ? "pause" : "play") },
			icon: playing ? "M6 4h4v16H6zM14 4h4v16h-4z" : "M7 4v16l13-8z",
			disabled: !playable || invalid,
		},
		{
			id: "metronome",
			label: { en: copy("en", "metronome"), "zh-CN": copy("zh-CN", "metronome") },
			icon: metronomeIcon,
			pressed: metronomeOn,
			disabled: !playable,
		},
		{
			id: "tempo",
			label: { en: tempo, "zh-CN": tempo },
			pressed: speedOpen,
			disabled: !requestedScore || invalid,
		},
	]);
}

const childNamed = (parent, name) => parent && [...parent.children].find((child) => child.localName === name);

function scoreTitle(text) {
	const xml = parser.parseFromString(text, "application/xml");
	const root = xml.documentElement;
	if (!["score-partwise", "score-timewise"].includes(root.localName)) throw new Error("Invalid score");
	const title = childNamed(root, "movement-title") ?? childNamed(childNamed(root, "work"), "work-title");
	return title?.textContent?.trim() ?? "";
}

function midiBinary(scoreModel) {
	const midi = new alphaTab.midi.MidiFile();
	const handler = new alphaTab.midi.AlphaSynthMidiFileHandler(midi, true);
	const generator = new alphaTab.midi.MidiFileGenerator(scoreModel, api.settings, handler);
	generator.applyTranspositionPitches = true;
	generator.generate();
	const bytes = midi.toBinary();
	return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
}

function moveCursor(time) {
	const output = api.player?.output;
	if (!output || !playback) return;
	output.updatePosition(time ?? playback.sequencer.currentHighResolutionTime * 1000);
}

function follow() {
	cancelAnimationFrame(clock);
	const step = () => {
		if (!playback || playback.sequencer.paused) return;
		moveCursor();
		refreshTempo();
		clock = requestAnimationFrame(step);
	};
	clock = requestAnimationFrame(step);
}

// alphaTab only moves the cursor. SpessaSynth plays the SoundFont.
const media = {
	rate: 1,
	volume: 1,
	get backingTrackDuration() {
		return (playback?.sequencer.duration ?? 0) * 1000;
	},
	get playbackRate() {
		return this.rate;
	},
	set playbackRate(value) {
		this.rate = value;
		if (playback) playback.sequencer.playbackRate = value;
	},
	get masterVolume() {
		return this.volume;
	},
	set masterVolume(value) {
		this.volume = value;
		if (playback) playback.gain.gain.value = value;
	},
	play() {
		if (!playback || !songReady) return;
		playback.sequencer.play();
		follow();
		void playback.audio.resume().then(() => {
			if (playing && playback && !playback.sequencer.paused) startMetronome();
		});
	},
	pause() {
		cancelAnimationFrame(clock);
		stopMetronome();
		playback?.sequencer.pause();
		moveCursor();
	},
	seekTo(time) {
		if (!playback) return;
		const seconds = time / 1000;
		playback.sequencer.currentTime = seconds;
		// pausedTime updates only after the worklet replies, so keep the local clock in step.
		if (playback.sequencer.paused) playback.sequencer.pausedTime = seconds;
		moveCursor(time);
		if (playing && metronomeOn) startMetronome();
	},
};

function beatLength(bpm) {
	return (60 / Math.max(1, bpm)) * beatUnit;
}

// SpessaSynth reports 120 until the score tempo arrives. Ignore that placeholder.
function metronomeBpm() {
	const live = playback?.sequencer.currentTempo || 0;
	if (!(live > 0)) return 0;
	if (Math.abs(live - 120) <= 0.5 && Math.abs(writtenTempo - 120) > 0.5) return 0;
	return live;
}

function alignMetronome(songTime, bpm) {
	const length = beatLength(bpm);
	const index = Math.floor(Math.max(0, songTime) / length + 1e-4);
	const beatStart = index * length;
	if (songTime - beatStart <= Math.min(0.05, length * 0.35)) {
		beatIndex = index;
		nextBeatSongTime = beatStart;
	} else {
		beatIndex = index + 1;
		nextBeatSongTime = beatStart + length;
	}
}

function clickAt(when, accent) {
	const audio = playback?.audio;
	if (!audio) return;
	const osc = audio.createOscillator();
	const gain = audio.createGain();
	osc.type = "sine";
	osc.frequency.setValueAtTime(accent ? 1480 : 980, when);
	gain.gain.setValueAtTime(accent ? 0.2 : 0.1, when);
	gain.gain.exponentialRampToValueAtTime(0.001, when + 0.03);
	osc.connect(gain);
	gain.connect(audio.destination);
	osc.start(when);
	osc.stop(when + 0.04);
}

function stopMetronome() {
	clearTimeout(metronomeTimer);
	metronomeTimer = 0;
}

function runMetronome() {
	if (!metronomeOn || !playing || !playback || playback.sequencer.paused) return;
	const sequencer = playback.sequencer;
	const songNow = sequencer.currentTime;
	const bpm = metronomeBpm();
	if (bpm) {
		if (!gridBpm) alignMetronome(songNow, bpm);
		gridBpm = bpm;
		const length = beatLength(bpm);
		if (nextBeatSongTime < songNow - length) alignMetronome(songNow, bpm);
		const horizon = songNow + 0.12 * Math.max(sequencer.playbackRate, 0.1);
		let scheduled = 0;
		while (nextBeatSongTime <= horizon && scheduled < 8) {
			const delay = Math.max(0, (nextBeatSongTime - songNow) / Math.max(sequencer.playbackRate, 0.1));
			clickAt(playback.audio.currentTime + delay, beatIndex % beatsPerBar === 0);
			nextBeatSongTime += length;
			beatIndex += 1;
			scheduled += 1;
		}
	}
	metronomeTimer = window.setTimeout(runMetronome, 40);
}

function startMetronome() {
	stopMetronome();
	gridBpm = 0;
	if (!metronomeOn || !playing || !playback) return;
	runMetronome();
}

function applySpeed(percent) {
	speedPercent = Math.min(300, Math.max(10, Math.round(percent)));
	speedNumber.value = String(speedPercent);
	speedSlider.value = String(speedPercent);
	media.playbackRate = speedPercent / 100;
	refreshTempo();
}

function readMeter(scoreModel) {
	const bar = scoreModel.masterBars?.[0];
	beatsPerBar = Math.max(1, bar?.timeSignatureNumerator || 4);
	beatUnit = 4 / Math.max(1, bar?.timeSignatureDenominator || 4);
	writtenTempo = scoreModel.tempo || 120;
}

function closeSpeed() {
	if (!speedOpen) return;
	speedOpen = false;
	speedPanel.hidden = true;
	refreshToolbar();
}

speedPanel.addEventListener("submit", (event) => event.preventDefault());
speedSlider.addEventListener("input", () => applySpeed(Number(speedSlider.value)));
speedNumber.addEventListener("input", () => {
	const value = Number(speedNumber.value);
	if (value >= 10 && value <= 300) applySpeed(value);
});
speedNumber.addEventListener("change", () => {
	const value = Number(speedNumber.value);
	applySpeed(Number.isFinite(value) ? value : speedPercent);
});
document.addEventListener("pointerdown", (event) => {
	if (!speedOpen || speedPanel.contains(event.target)) return;
	closeSpeed();
});
document.addEventListener("keydown", (event) => {
	if (event.key === "Escape") {
		closeSpeed();
		return;
	}
	if (event.key !== " " || event.repeat || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.isComposing) return;
	const target = event.target;
	if (target instanceof Element && target.closest("input, textarea, select, button, a, [contenteditable]:not([contenteditable='false'])")) return;
	event.preventDefault();
	if (playable) api.playPause();
});

function loadSong(scoreModel, token) {
	if (!playback || token !== songGeneration) return;
	songReady = false;
	refreshPlayable();
	playback.sequencer.pause();
	return new Promise((resolve, reject) => {
		playback.finish = (error) => {
			playback.finish = undefined;
			if (error) reject(error);
			else resolve();
		};
		try {
			playback.sequencer.loadNewSongList([{ binary: midiBinary(scoreModel), fileName: "score.mid" }]);
		} catch (error) {
			playback.finish = undefined;
			reject(error);
		}
	}).then(() => {
		if (token !== songGeneration || invalid) return;
		songReady = true;
		refreshPlayable();
	});
}

function publishSong() {
	if (!playback || !synthReady || !requestedScore) return;
	const scoreModel = requestedScore;
	const token = ++songGeneration;
	songChain = songChain.then(() => loadSong(scoreModel, token)).catch((error) => {
		console.error("MusicXML playback could not be prepared", error);
		songReady = false;
		refreshPlayable();
	});
}

async function startPlayback() {
	const { Sequencer, WorkletSynthesizer } = await import("./spessasynth.mjs");
	const audio = new AudioContext();
	await audio.audioWorklet.addModule(resource("./spessasynth_processor.min.js"));
	const synth = new WorkletSynthesizer(audio);
	await synth.isReady;
	const gain = audio.createGain();
	gain.gain.value = media.volume;
	synth.connect(gain);
	gain.connect(audio.destination);
	const sequencer = new Sequencer(synth);
	sequencer.skipToFirstNoteOn = false;
	sequencer.loopCount = 0;
	sequencer.autoNextSong = false;
	playback = { audio, synth, gain, sequencer };
	sequencer.playbackRate = media.rate;
	sequencer.eventHandler.addEvent("songChange", "score", () => playback.finish?.());
	sequencer.eventHandler.addEvent("songEnded", "stop", () => {
		if (playing) api.stop();
	});
	sequencer.eventHandler.addEvent("midiError", "error", (error) => {
		console.error("MusicXML playback could not be prepared", error);
		songReady = false;
		refreshPlayable();
		playback.finish?.(error);
	});
	const font = await fetch(resource("./soundfont/GeneralUser-GS.v2.0.3.sf3"));
	if (!font.ok) throw new Error("SoundFont is missing");
	await synth.soundBankManager.addSoundBank(await font.arrayBuffer(), "general-user");
	synthReady = true;
	publishSong();
	refreshPlayable();
}

api.playerReady.on(() => {
	cursorReady = true;
	if (api.player?.output) api.player.output.handler = media;
	refreshPlayable();
});
api.playerStateChanged.on(({ state }) => {
	playing = state === 1;
	refreshToolbar();
});
api.error.on(() => {
	invalid = true;
	refreshLabels();
	refreshPlayable();
});
window.loomEditor.onToolbarAction((id) => {
	if (id === "playback" && playable) api.playPause();
	if (id === "metronome" && playable) {
		metronomeOn = !metronomeOn;
		refreshToolbar();
		if (metronomeOn) void playback?.audio.resume().then(() => startMetronome());
		else stopMetronome();
	}
	if (id === "tempo" && requestedScore && !invalid) {
		speedOpen = !speedOpen;
		speedPanel.hidden = !speedOpen;
		refreshToolbar();
		if (speedOpen) speedNumber.focus();
	}
});
refreshToolbar();

window.loomEditor.onDocument((documentState) => {
	const { text, language } = documentState;
	document.documentElement.lang = language;
	labels = messages[language] ?? messages.en;
	if (text !== source) {
		source = text;
		invalid = false;
		songReady = false;
		requestedScore = undefined;
		api.stop();
		try {
			const imported = alphaTab.importer.ScoreLoader.loadScoreFromBytes(encoder.encode(text), api.settings);
			imported.title = scoreTitle(text);
			requestedScore = imported;
			readMeter(imported);
			api.renderScore(imported, imported.tracks.map((track) => track.index));
			publishSong();
		} catch (error) {
			console.error("MusicXML could not be opened", error);
			requestedScore = undefined;
			writtenTempo = 0;
			invalid = true;
			score.replaceChildren();
		}
		refreshPlayable();
	}
	refreshLabels();
});

startPlayback().catch((error) => {
	console.error("Playback could not start", error);
});
