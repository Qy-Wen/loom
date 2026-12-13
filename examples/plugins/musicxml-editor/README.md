# MusicXML editor for Loom

Run `npm ci` and `npm run build` in this directory. In Loom, go to **Settings → Editor extensions → Install from file** and select `musicxml.loom-editor`. Open a copy of `example.musicxml` from the library. The extension can display and play the score offline. Press Space to play or pause. The metronome button ticks during playback. The tempo button shows the current quarter-note speed and opens a control that scales the whole score, as MuseScore’s playback speed does.

在本目录运行 `npm ci` 和 `npm run build`。在 Loom 中打开 **设置 → 编辑器扩展 → 从文件安装**，选择 `musicxml.loom-editor`。将 `example.musicxml` 的副本放进素材库并打开，即可离线查看和播放乐谱。按空格可以播放或暂停。节拍器按钮会在播放时打点。速度按钮显示当前四分音符速度，点开后可以按整首乐谱的比例调节，做法与 MuseScore 的播放速度相同。

During `npm install` or `npm ci`, the `postinstall` script downloads the SF3 version of S. Christian Collins's GeneralUser GS 2.0.3 from alphaTab and verifies its SHA-256. Run without `--ignore-scripts` on a fresh checkout. The built plugin includes the SoundFont and its license. alphaTab draws the notation and cursor; SpessaSynth (Apache-2.0) plays the SoundFont. The package also includes the SpessaSynth, spessasynth_core, stb-vorbis, and fflate licenses. [Source](https://github.com/CoderLine/alphaTab/blob/0555b397dc7e93a6b54b02adb0f33ad706c89eab/website/static/files/soundfonts/GeneralUser-GS.v2.0.3.sf3) · [License](soundfont/LICENSE.txt)

执行 `npm install` 或 `npm ci` 时，`postinstall` 会从 alphaTab 下载 S. Christian Collins 制作的 GeneralUser GS 2.0.3 的 SF3 版，并校验 SHA-256。首次安装时需要启用安装脚本。成品插件包含音色库和许可证。alphaTab 负责绘谱和光标，SpessaSynth（Apache-2.0）负责用这份音色库播放。包内同时包含 SpessaSynth、spessasynth_core、stb-vorbis 和 fflate 的许可证。 [来源](https://github.com/CoderLine/alphaTab/blob/0555b397dc7e93a6b54b02adb0f33ad706c89eab/website/static/files/soundfonts/GeneralUser-GS.v2.0.3.sf3) · [许可证](soundfont/LICENSE.txt)

## Package and API

- A `.loom-editor` file is UTF-8 JSON with `manifest` and `files`. The manifest lists a publisher-qualified ID, version, `apiVersion: 2`, English and Chinese names, filename suffixes, and whether editing is supported. `files` maps relative resource paths to base64-encoded bytes and must include `index.html`.
- Register `window.loomEditor.onDocument(callback)` to receive `text`, `language`, `editing`, and `generation`. For an edit, call `window.loomEditor.edit(updatedText, generation)` with the generation of the last document received. Loom handles undo, redo, and saving the current file.
- Call `setToolbar(items)` to replace the contributed toolbar in display order. An empty list removes the toolbar. Use `{ command }` for `favorite`, `delete`, `editMode`, `undo`, `redo`, or `save`. Use `{ id, label: { en, "zh-CN" }, disabled?, pressed? }` for a custom button and receive its ID through `onToolbarAction(callback)`. Editable plugins can also call `setEditing(boolean)` from their own controls.
- 调用 `setToolbar(items)` 按列表顺序注册按钮，传入空列表可清空工具栏。用 `{ command }` 选用 Loom 内置操作，也可以用 `{ id, label: { en, "zh-CN" }, disabled?, pressed? }` 注册自定义按钮，并通过 `onToolbarAction(callback)` 接收点击。可编辑插件也可以在自己的界面里调用 `setEditing(boolean)` 切换编辑状态。
- Add `icon` to a custom button to display a filled SVG path in a 24 × 24 viewBox. Pass the path's `d` value, such as `M7 4v16l13-8z`. The localized label is still used for the tooltip and screen readers.
- 给自定义按钮添加 `icon` 可显示填充图标。传入 24 × 24 视口中的 SVG 路径 `d` 值，例如 `M7 4v16l13-8z`。中英文标签仍用于悬停提示和屏幕阅读器。
- Mark document-editing controls with `data-loom-document-editor` to enable Loom's undo and redo shortcuts when the document has matching history. Other controls keep their own keyboard behavior.
- 在文档编辑控件上添加 `data-loom-document-editor`。文档有对应历史时，Loom 会处理撤销或重做快捷键；搜索框等其他控件保留自己的快捷键行为。
- This API version accepts UTF-8 text documents. Keep scripts and assets inside the package. The view has access to the installed package resources and the document opened in that view.
