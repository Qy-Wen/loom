**English** | [简体中文](./AGENTS.zh-CN.md)

1. At the current stage, keep the architecture clear and simple and keep modules well decoupled. If that cannot be maintained, aggressive and backward-incompatible refactoring is allowed.
2. When a decision is uncertain, ask me instead of making the decision privately and continuing.
3. Keep documentation concise and clear. Omit discussion history unless it is necessary; record final conclusions instead.
4. When writing code, account for both macOS and Windows.
5. Follow the existing commit message format: `type(scope): summary`, e.g. `fix(chat): polish tool call headers`. Omit `(scope)` when unnecessary.
6. Running the full e2e suite is slow. Unless necessary, run only the e2e tests related to the files you changed. On macOS in Cursor, disable the sandbox when running e2e tests, or Electron will crash.
7. User-facing copy must cover both English and Chinese. It follows the interface language; do not leave a user-visible string in only one language.
