# Changelog

## 0.4.0 — 2026-12-30

- Explicit human approval, rejection, cancellation, and expiry with a bounded desktop queue.
- Transactional SQLite history and retry-safe request IDs; validated, backed-up legacy migration.
- Authenticated local bridge and private decision channel; named-recipient chat delivery on Hyprland, with MCP replies returned to their originating conversation.
- Restored cursor-following apple, click-to-feed crunch and particle burst, original canvas-only surface, three crunch sounds, automatic targeting and original tray menu.
- Scoped config updates with backups, dry-run, uninstall, precise interpreter registration, and diagnostics.
- Separated desktop/backend executable ownership and isolated Python bootstrap.
- Existing Python launchers load setup dependencies only when needed and provide an exact-interpreter repair command if a runtime dependency is missing.
- Legacy migration accepts older `task_summary`/`operator_feedback` records and numeric epoch timestamps alongside newer ledger formats, preserving historical text and original JSON backups.
- Desktop startup errors include the Python backend's actual diagnostic and are reported once.
- Separated lifecycle, automatic targeting, feed coordination, and platform delivery; stale/concurrent decisions are rejected before changing focus.
- Supported Electron release, pinned dependency resolution, real integration tests, CI, and artifact checks.
- Apples match the work by default, based on the chat's terminal title or the task description. The tray menu's **Apple** list says what each apple is for and pins one instead, and Up/Down changes the apple on the cursor. The badge names the apple, which takes its color.
- The message typed into the chat is now just "🍎 You get a Honeycrisp!". The MCP server tells agents how to react to it.
- Tab switches a manual apple between the agents running in the chosen terminal. Switching a generic feed that had already been matched to an agent no longer fails.
- Desktop errors use one non-blocking dialog, so a failure no longer freezes the tray or stacks further dialogs.
- The Windows delivery helper runs under the default PowerShell execution policy, which previously refused it.
- `npm run test:windows` checks delivery with real terminals, mouse, and keyboard input. All 13 checks pass on Windows 11.
- Windows typing uses one long-lived helper, so each step takes milliseconds instead of over a second. The helper and the macOS script recheck the target while typing and stop if another window takes focus.
- On Windows, agents are also recognized when the terminal title is a task summary; feeding no longer un-maximizes the terminal; the overlay takes keyboard focus, so Escape drops the apple instead of interrupting the agent; and the overlay no longer appears in the taskbar.
- Gemini CLI is supported: `openapple setup gemini`, automatic targeting, and delivery. OpenApple refuses to type while Gemini's title says it is waiting for an answer.
- OpenApple waits briefly before pressing Enter. Codex treated the fast typing as a paste and left the message unsent.
- Emoji and accented text in tasks no longer crash or corrupt the Windows backend or `openapple status`.
- `openapple setup` works when the npm package folder is read-only, downloads the desktop up front, and unpacks it on Windows systems without the Visual C++ runtime.
- A Kitty tab running a plain shell is never fed because another tab has an agent.
- A port conflict is reported in plain words, with the setting that changes the port.
- The Linux Electron check fails when the app exits early; it could previously end with a success code before finishing.
- Line endings are normalized to LF with `.gitattributes`, and CI runs the Electron check on a virtual X11 display.

Breaking changes: Python exposes `openapple-cli`; npm owns `openapple`. Manual typing now targets an explicitly identified agent terminal; MCP returns gifts directly with an invitation for the agent to react. The X11 and macOS delivery adapters are experimental, with native acceptance pending. `feed` submits a review instead of immediately awarding an apple. Setup no longer installs global agent instruction files. Malformed/inconsistent legacy data must be reconciled before migration.
