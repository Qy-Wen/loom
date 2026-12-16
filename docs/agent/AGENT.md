**English** | [简体中文](./AGENT.zh-CN.md)

# Agent Architecture

Loom's creative-asset agent runs on vendored `pi-durable`. Model/provider integration uses npm `pi-ai`; AG-UI is the frontend protocol. See [EVALS](./EVALS.md), [MEMORY](./MEMORY.md), and [PERMISSION](./PERMISSION.md).

Chat provider/catalog/auth, provider login, and per-conversation model selection are live; see [SETTINGS](../SETTINGS.md).

## 1. Boundaries

```
Renderer: @loom/ag-ui-react + Loom session/tool views
    │ IPC (plain DTOs) / localhost HTTP SSE (AG-UI)
Main: AG-UI HTTP server + AgUiAdapter + ChatService
    │ @loom/agent
Loom: LibraryRuntime + extensions/documents/tool adapters
    │ durable-adapter.ts
Vendor: pi-durable + pi-codemode
    │ pi-ai models / chord / node:sqlite
```

- `packages/agent/src/durable-adapter.ts` is the only vendor import boundary. `@loom/agent` and `@loom/agent/durable` forward native handles and add Loom assembly/policy.
- Main holds `Harness`, `Registry`, and `Conversation` handles. IPC exposes `LoomSessionRecord` / `LoomSessionSummary`; IDs are decimal strings. Renderer never holds durable handles.
- Durable owns scheduling, inboxes, retry, compaction, task cancellation, and recovery. Loom does not recreate lanes or a session manager.
- Retrieval/index storage remains separate in `packages/core`.

`LibraryRuntime` owns one library's Harness, Registry, and storage. App-scoped `ChatService` opens/closes that runtime and owns input preparation/submission, permissions, defaults, history DTOs, and notifications. The local HTTP server routes requests, and `AgUiAdapter` translates durable state into AG-UI events. Connections retain their original library runtime when the app switches libraries. Parent/specialist extension assembly is shared with headless evaluations through `createChatExtensions()`.

`packages/agent/src` groups by responsibility:

| Responsibility | Modules |
|---|---|
| Native boundary and model configuration | `index`, `durable`, `durable-adapter`, `chat-provider` |
| Library owner and conversation metadata | `library-runtime`, `conversation-metadata`, `session-title` |
| Tools, specialists, permissions | `pi-tools`, `chat-extensions`, `specialist`, `tool-gate`, `tool-permission`, `workspace-path` |
| Prompt sections | `library-extension`, `library-auto-memory`, `library-skills` |
| Composer and send-time context | `attachments`, `composer-asset`, `composer-image` |
| Contracts and context occupancy | `types`, `session-dto`, `context-usage` |
| Diagnostics | `durable-trace`, `trace-models`, `trace-privacy`, `trace-store`, `trace-types` |

Keep runtime scheduling in durable. Instructions use native configuration, attachments fold before submit, and memory/skills use sections; do not retain duplicate provider-time transforms, prompt concatenators, or the old telemetry recorder.

## 2. Vendor workflow

`vendor-pi-durable/src` and `vendor-pi-codemode/src` mirror upstream `main` from the same commit. Each `UPSTREAM` records provenance. External model/runtime dependencies remain npm; codemode is a private workspace retaining upstream imports.

```bash
git checkout vendor-clean
pnpm vendor:sync                 # optionally specify a ref
git add packages/agent/vendor-pi-durable packages/agent/vendor-pi-codemode
git commit -m "vendor: sync pi durable main"
git checkout main
git merge vendor-clean
```

Sync requires `vendor-clean`, uses one temporary clone, excludes tests/testing/benchmarks, and supports macOS and native Windows. Keep Loom-owned code outside both vendor `src/` trees; no upstream-source edits are needed for integration.

## 3. Library ownership and persistence

- `LibraryRuntime.open(root, options, context)` opens `<library>/.loom/agents/sessions/loom.sqlite` with `node:sqlite`, creating one Harness and Registry. Close delegates to durable and leaves unfinished tasks recoverable.
- Canonical-path reservation prevents duplicate owners within a process. Electron uses an app single-instance lock; other programs must not open the same store as a second active owner. WAL is not owner coordination. Windows runtime validation remains pending.
- `ChatService` installs resources before `resume()`, clears stale approval documents, records the usage baseline, then resumes native recovery.
- New independent conversations receive library cwd and current Chat/instruction defaults. Forks retain as-of agent configuration. Default models fill new or unselected conversations; existing conversations keep their saved selection, and each conversation can switch its model/thinking in the composer toolbar (rejected while busy, effective from the next request). Tools replace registry extensions in place.
- `LoomConversationDoc` stores latest title/archive/hidden/creation metadata outside model context. Forks append `（分支）`, clear archive/hidden, and leave the source unchanged.
- Loom metadata, approvals, and frozen memory use `history: "latest"` and checkpoint every ordinary change as a complete base. SQLite removes previous stored revisions for these current-state documents.
- Chat DTOs paginate native fork-aware `conversation.entries()` history, not compacted `context().entries`. Compaction summaries are not user messages. List/record timestamps use the last non-system, non-compaction message.
- In the chat composer, `/compact` summarizes older model context and keeps the full transcript. Type `/` to open the command list.
- "Branch from here" at the end of a reply uses fork-after: it forks at that reply entry, so the new conversation holds the history up to and including it; the source is left alone and keeps running. It appears only on the last plain-text reply of each turn (not on turns that end in a tool call or a failed request). Fork-before finds the preceding entry in full history, including a start anchor for the first question and messages removed from model context by compaction; edit-and-send (branch-before) uses it to create the fork and archive the source, and the UI no longer exposes it on its own. Closing an empty conversation (no chat messages or pending input) hides it without adding History; conversations with messages are archived. Internal start/system entries do not count as chat; inherited fork messages do. Delete hides the conversation, preserving ancestry and files already written.
- Legacy directories under `.loom/` are ignored: neither read nor deleted.

## 4. Tools, specialists, prompt

- `createWorkspaceTools()` returns durable `read`, `bash`, `edit`, and `write`. Environment/cwd is per conversation; bash preparation delegates to the core process sandbox. Images use upstream Photon workers.
- `main/tools/catalog.ts` assembles application tools. The transport-independent `@loom/agent/tools` exports `ToolCatalog`, `ToolExecutor`, and `ToolApprovals`. Definitions record library/application scope and external exposure; undecided tools are excluded from external listings. MCP/HTTP servers are not connected yet.
- Built-in application tools use shared schema validation, library task admission, and cancellation. External adapters must supply a connection-bound `LocalCore.bindLibraryTasks()` binding and authorization callback; reopening the same path also expires old bindings. Dynamic third-party tools retain their existing Agent assembly.
- Business results use `content + data`. `toDurableTool()` maps content to durable `output` and business `data` or explicit UI `details` to JSON `details`, using `replay: "unsafe"` for external effects.
- Main and specialist agents share `createToolResultStorage()`, an `afterTool` hook before durable's final truncation. Text over 50 KiB or 2,000 lines is saved in `.loom/agents/tool-results/<conversationId>/<taskId>.txt`; the model gets a UTF-8-safe preview of up to 2 KiB, the full path, and bounded-read instructions. Images, error status, UI details, and structured output are preserved. `read` and results already carrying a `full_output` diagnostic are not saved again. Failed writes warn and fall back to durable truncation. Files remain available across reopen/fork, without automatic expiry; `.agents` is not indexed as assets. Streamed text already discarded before the hook cannot be recovered; shell tools retain their existing spill mechanism.
- Parent chat keeps workspace, FFmpeg, describe/embed, other application tools, all connected MCP tools, and, while a DeepSeek key is configured and General allows it, `web_search` and `web_fetch`. Parent and retrieve share `search_assets`, `deep_search_assets`, and `inspect_asset`; retrieve also has `read`. Supplied IDs require inspect first, without searching for the same asset; source text is read from the returned `relativePath`. The parent handles a single retrieval task directly, even when it needs multiple steps, and considers retrieve only for multiple independent retrieval tasks that can run in parallel, passing each task's question and needed asset IDs in the goal. Create uses `read`, `edit`, `write`, `bash`, `inspect_asset`, the FFmpeg media tools (including `run_ffmpeg` and `run_ffprobe`), and the same MCP tools as the parent. It has no `search_assets` or `deep_search_assets`, describe/embed, property, relation, or settings tools. The parent chooses direct MCP calls or delegation to create based on the task. All use the same permission gate; retrieve has no MCP tools.
- Each specialist tool creates a foreground task-owned conversation. Independent calls can run together. The child sees only its goal and specialist prompt; it cannot spawn another specialist. Parent receives the summary, not the child transcript. Stop cascades through ownership. Request IDs make safe specialist replay reuse its child/submission.
- `createLibraryExtension()` assembles tools and preamble/skills/memory sections. User instructions use native `agent.instructions`.
- Skills scan `.loom/agents/skills/` and `~/.loom/skills/`, via durable `ExecutionEnv`, on request preparation. Discovery honors scoped ignore files, skips skills disabled in each root's `.loom-skills.json`, diagnoses invalid/duplicate metadata, and skips symlinks. The catalog contains name/description/location, never bodies; the model uses `read` on demand. `disable-model-invocation` removes a skill from the catalog. An enabled library skill with the same name replaces the enabled home skill. Home skills do not travel with the library. E2E uses a private directory in place of `~/.loom`.
- The skills prompt names `~/.loom/skills/` for every library and `.loom/agents/skills/` for this library only. A library skill with the same name is used instead. A new skill is created in `~/.loom/skills/` by default. Writing a home skill is outside the library, so Basic and Standard ask first.
- Memory is a creation-time `LoomMemoryDoc` snapshot, retained on forks/reopen. `auto_memory` writes `.loom/agents/memory/MEMORY.md` immediately but affects only later conversations' prompts. Specialists do not select this extension. See [MEMORY](./MEMORY.md).
- `ToolApprovals` owns shared policy and cancellable approval waits. The Agent's `ToolGate` adapts it through `ToolTask.beforeTool` and `LoomApprovalsDoc`; the app watches pending rows without duplicate approvals. Remembered command rules and sandbox policy are in [PERMISSION](./PERMISSION.md).

## 5. Send-time context

Placed files become `<asset_ref>` blocks in user text; folders become `<folder_ref>` blocks containing only `path: library/relative/folder`. Folder references do not attach directory contents. Assistant replies use the same folder blocks. Clicking one preserves list/icon mode and locates and expands the folder in the sidebar. Implicit selection becomes `<ui_selection>` inside a `<system-reminder>` after the words. Fold once **before submit**, then persist the resulting model content unchanged; no attachment sidecar or provider-time conversion is required.

`ChatService.prepareTurn()` consumes staged inputs, folds context, validates empty input, and initializes the title for both ordinary turns and queued follow-ups. Admission waits until the transport observer is attached. Replaying an existing request reuses its submission without consuming the next draft.

`loom.user` entry data keeps display text, so bubbles omit the implicit reminder. Explicit JPEG/PNG/GIF/WebP chips also attach native image content (up to 4, 8 MiB each) to prompts and queued follow-ups; bytes are resolved by live library ID before sending. Other formats remain references. Text-only models receive pi-ai's image-omitted placeholder. Pasted screenshots and external JPEG/PNG/GIF/WebP images attach directly to the message without creating library assets. History stores their bytes and filenames for preview and resend, with the same limits as library images. Removing an attachment removes its image from the next message. Repeated selection is detected in persisted folded content; existing messages are never rewritten. Asset refs copy stable IDs and library-relative paths; clicking resolves the current asset by ID, falling back to path.

MCP uses the official SDK and discovers every tool-list page before caching output schemas and task requirements. Embedded text/image resources are unwrapped; when `content` is empty, `structuredContent` becomes JSON text. Existing content takes precedence over structured fallback. Results then use the same `toDurableTool()` adapter as application tools: text/images remain native output; other blocks become JSON text. MCP `isError` becomes a tool failure using readable text; cancellation reaches the server and late results are discarded.

Durable applies its common text limits (2,000 lines / 50 KiB); images have no common size cap. There is no MCP-specific media processing, truncation, or file cache. Original images remain in durable history for model input. UI history and live tool results carry only `loom-asset://chat-image/<conversation>/<entry>/<contentIndex>` references; tool cards load the bytes on demand instead of transporting base64 through IPC/SSE. Text-only tool results keep their existing representation.

## 6. AG-UI and live rendering

`AgUiAdapter` extends `AbstractAgent`; clones retain the chat service and shared connection lifecycle. `ag-ui-events.ts` presents native conversation state, including partial text/reasoning, child tools, and approvals, independently of submission and subscription management. `Conversation.watch()` provides the initial value and subsequent states; `ConversationTranscript` merges bounded windows and fills missed ranges. Completion waits for submission settlement and presentation of its answer, with no active run.

| Durable / Loom state | AG-UI |
|---|---|
| Input submission / settlement | `RUN_STARTED`, `RUN_FINISHED` / `RUN_ERROR` |
| `pi.live.generation.message` | text/reasoning increments |
| Committed entry | `loom.user_entry`, `loom.adopt_entry` |
| `pi.live.tools`, committed tool results | tool start/args/end/result, progress activity |
| Approval document | `loom.tool_gate` activity |
| Tool result details | `loom.tool_result` custom event |
| Retry / compaction | retry activity / compaction custom event |
| Attach / reconnect | Snapshot of active work and unadmitted input only |
| Completion | `loom.history_changed`, requesting newly committed entries |

History and live state are separate. `useSessions` initially loads full history over IPC, then requests entries after the last committed ID. It coalesces concurrent refreshes and rejects stale results after switching conversations or libraries. SSE does not send saved history; completion only invalidates it. Send requests contain only the current user message; durable builds model context.

Partial state is maintained per block, emitting only unseen text/thinking suffixes. User admission persists the client message ID; assistant adoption renames both answer and reasoning IDs. History/live reconciliation uses IDs, with committed content authoritative while retaining live specialist calls. It never guesses from text, list lengths, or historical tails. Follow-ups also use client IDs to reconcile queued/admitted state. A queued follow-up can be withdrawn by client ID (`cancelFollowUp` → `abortSubmission`) until it is placed into the run; after that it is a normal message. Tool call IDs are always namespaced by conversation.

In the renderer, `session-chat` assembles session and branch actions; `use-sessions` owns selection and committed history, `use-chat-stream` owns live ID adoption and submission boundaries, `chat-composer` / `chat-composer-input` own input and attachments, and `chat-messages` / `chat-scroll` own display and scroll following.

The renderer creates an AG-UI agent for the active thread and attaches to its durable stream. Editing an earlier question forks and switches first, then submits once after the new thread connects. Reload while a child waits for approval replays its card and pending state. Child tool/approval watchers attach through persisted specialist details and restore from their snapshots. Child text stays out of parent model history. Follow-ups use native `whenBusy: "followUp"`; Stop drops unadmitted inputs and aborts foreground owned work.

Work continues after the HTTP client detaches. Stop aborts the matching run in its thread. Connect restores partials, tools, and child approvals from durable snapshots. Chat history comes from persisted entries, including after a main-process crash. A completed submission reconnects without waiting for a new run to finish, even if its answer was compacted.

After SIGKILL, a streaming request is resent from its committed checkpoint. Interrupted partial text remains as `aborted` history but is excluded from the resent model context. An executing unsafe tool is not replayed and reports that it may have partially run. OS children may survive independently; external effects are not guaranteed exactly-once.

Main binds HTTP to `127.0.0.1` on a random port, allows the renderer's origin, and requires a per-launch token passed to the renderer over IPC. The server closes on quit. Development traces use a Loom extension/commit observer and public model-call instrumentation, persisted at `.loom/agents/traces/telemetry.sqlite`. The Traces window reads history and live revisions. See [TRACE](./TRACE.md) for timing, privacy, recovery, and validation boundaries.

The context ring estimates current-model window occupancy; click for `~percent / window`. `contextUsage()` reads native active `ContextView`, uses applicable current-provider/model assistant usage after the latest head (including cache and output), then estimates trailing messages. Without applicable usage after creation, compaction, or model changes, it estimates active messages, including system/tool schemas/images, not full chat history or cumulative spend. Committed messages, compaction, and model settings changes refresh it; unconfigured Chat hides it. The model window comes from settings, defaulting to 128k; this is not an exact tokenizer measurement.

## 7. Validation

Agent/app typechecks and unit suites pass; vendor source/compiled-worker checks pass. Electron acceptance covers persistence, specialist approvals, post-compaction reload/old-message forks, and SIGKILL/restart during approval, streaming, and external bash execution. It checks unduplicated user inputs, no unsafe tool replay, and text visible **before** model completion. Optional live acceptance:

```bash
cd packages/app
LOOM_E2E_LIVE_CHAT=1 node --env-file=../../.env node_modules/@playwright/test/cli.js test live-chat.spec.ts
```

DeepSeek live streaming, compaction anchor recall, and prompt-cache evals pass. After aligning retrieve instructions and inspect mock fields with the product, strict live tool gold passed 4/4 twice without relaxing gold. Windows on-device validation and controlled old/new eval comparisons remain; no claim of complete parity. See [EVALS](./EVALS.md) for results and limitations.
