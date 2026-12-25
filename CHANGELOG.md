# Changelog

[简体中文](./CHANGELOG.zh-CN.md)

## [Unreleased]

## [v0.2.6]

- Search the model picker when choosing a chat model.
- While a reply is running, messages you send wait in a queue. Take a queued message back to edit it.
- Chat messages render inline math.
- Copying a message shows that it was copied. Editing an earlier message keeps the editor in view.
- Refreshing history keeps tools in the order they ran. Tools run from the local library root.
- Sign-in errors appear next to the provider controls.
- Cloud backup shows how many files were checked separately from how much data was uploaded.
- An external update to a Markdown note keeps your reading position.
- Floating panel handles stay below the window chrome.

## [v0.2.5]

- Install a local editor extension and use it to open matching library files. Its toolbar icons appear in the editor. An HTML preview asks before using MIDI.
- Each library remembers which file-tree folders are expanded.
- Markdown reference-style links and images render, and the same library file previews the same way in either embed syntax.
- A chat citation opens the source file at the referenced lines and keeps the current Markdown mode. A selection chip jumps to those lines.
- Attach an image from outside the library directly to a chat message.
- Jumping to a heading keeps it below the toolbar, and the page does not shift while images load.
- Selected text stays highlighted as one continuous range.

## [v0.2.4]

- Reopen a library you used recently.
- Add selected Markdown text or table cells to the chat.
- Editing an earlier message can attach files and uses the same composer as a new message.
- Switching document tabs keeps the reading or editing mode and your place in the file. The sidebar selection follows the open tab.
- Expanding a folded heading keeps that heading in view.
- HTML embeds fit the width of the note column and stay steady while you resize the window or drag a divider.
- Sidebar shortcuts line up with the file tree, and the divider beside a side panel lines up with the panel.

## [v0.2.3]

- Each library keeps its own standing instructions. They are saved in that library and apply only there.
- Open a Markdown outline and jump to a heading.
- Collapse Markdown sections, and choose which heading level starts collapsed. Folds stay in place when the file changes outside the editor.
- Press Ctrl+Enter or Command+Enter to add a line while editing an earlier chat message.
- Selected files in the composer stay highlighted, and the caret can move past them.
- A reply still links to a library file when the reference is written on one line.
- The video playback bar stays visible while a video plays.
- Opening a Markdown note keeps the current sidebar selection.
- The Agent keeps existing Markdown links and embeds when it rewrites the surrounding text.

## [v0.2.2]

- Format or unescape JSON while editing a text file.
- Manage skills from their own Settings tab. Settings opens on General, and Agent sits above MCP.
- A finished reply marks its session tab while you are looking at another session.
- On macOS, the folder browser’s icon toolbar sits in the title row.
- The button that expands a collapsed side panel matches the sidebar control.
- On Windows, pulling a cloud backup works when the library is the root of a drive. Cloud backup errors follow the interface language.

## [v0.2.1]

- Type / in chat to run a command or insert a skill. Each skill stays on its own line.
- App settings and skills are stored in ~/.loom. A skill in the open library still overrides one with the same name.
- Double-click a session tab to rename it, drag tabs to reorder them, and see which session is working. Search the current conversation and archived sessions.
- Reopening a library restores the last view and the tabs that were open.
- Tool cards stay collapsed until opened and show how long a tool ran. A waiting tool expands so you can watch its output and still allow or skip it. Chat will not send while the context is being compacted.
- Press Ctrl+Enter or Command+Enter to add a line in the composer.
- Rename a folder when only the letter case changes.
- Copy a Markdown code block from the block itself. Longer conversations appear as you scroll.
- The traces window shows lifetime usage with units and descriptions.

## [v0.2.0]

- Embed a canvas board in a Markdown note and preview its cards and connections. Scrolling past the preview stays steady.
- HTML embeds in Markdown fit the width of the note, and titles of embedded notes sit centered under their frames.
- Click below a block at the end of a note and keep typing.
- HTML file cards on a canvas show the page itself.
- The button that collapses the right sidebar stays clickable.
- In macOS full screen, the toolbar sits farther from the top edge.
- Saving a color grade asks before replacing the original file.
- The Agent writes Loom wiki links and content embeds in Markdown.

## [v0.1.10]

- Delete individual cloud library copies from Settings while keeping local files.
- Paste files into the library faster. A file that only disappears for a moment stays until the library confirms it is gone.
- Click below a Markdown table at the end of a note and keep typing.
- On Windows, cloud backup compares file contents when only the creation time changes, so a timestamp change alone is not treated as an edit.
- Pulling a cloud backup refreshes search data for files overwritten while the local library database is kept.
- Chat messages use clearer type and stronger contrast in dark mode.
- The main window opens wider.

## [v0.1.9]

- Click blank space in the sidebar file list to select the library root while keeping the active file tab open.
- Right-click the library root in the sidebar to open its folder menu.
- Copy and paste a selected folder in the sidebar to create a sibling copy in the same directory.
- Paste files copied in Finder or File Explorer, and copy library files out through the system clipboard.
- On Windows, color grade previews render again while the sandbox is on.
- Moving up and down in Markdown no longer skips lines hidden by collapsed formatting.

## [v0.1.8]

- Edit Markdown in live, reading, and source modes. Format text with slash commands and context menus, edit tables in place, and embed notes, images, audio, video, and HTML.
- Edit and preview HTML and common plain-text files from the library.
- Create canvas boards with editable notes, file cards, and groups. Connections stay attached to the chosen sides as cards move. Play audio and video on the board and jump from a card to its source file.
- Open files in preview tabs, pin tabs you want to keep, and navigate back and forward through opened files.
- Follow file references in Graph as Markdown notes and canvas boards change.
- Back up libraries to Tencent Cloud COS and preview changes before pulling them into your local library.
- Switch between Markdown documents faster. Folders, Favorites, and Tags in the sidebar expand and collapse with matching animations and aligned icons and labels.
- Windows uses more compact title-bar controls, and sidebar drop previews follow the rounded window corner on macOS.

## [v0.1.7]

- The built-in MCP service exposes settings tools, so connected clients can work with Loom settings through MCP.
- Help now distinguishes topic navigation from page content, and Help and Settings use consistent scrollbars.
