# Validation evidence and manual release checklist

Local validation on 2026-11-15 used Python 3.13.14, MCP 1.30.0, Node 22.23.2, and Electron 45.3.2 on Linux.

- Python: **49 passing tests**, including independent-process persistence, duplicate decisions, equal-timestamp ordering, mixed historical ledger formats, migration preservation, setup failure paths, cancellation cleanup, a real MCP stdio client, and existing Python launchers without installed setup dependencies.
- Node: **23 passing integration tests**, including actual Python child/backend calls, concurrent HTTP clients, authenticated routing/limits, cancellation, backend crash handling, startup diagnostics, named-recipient/focus-change delivery behavior, platform helper contracts, and stale/concurrent decision guards.
- Python lint, formatting, and mypy checks pass; application JS syntax checks pass.
- Built wheel/sdist and npm archive; verified version/resource/license boundaries and isolated imports/entry points outside the source checkout. Clean npm setup also created a working isolated Python environment, registered only the selected agent in temporary configuration, and queried the installed CLI successfully (`python scripts/check_installation.py`).
- Headless Electron (`npm run test:desktop`): cursor-following and click-to-feed, named-recipient manual delivery with stubbed `hyprctl`/`wtype`, and an actual MCP client receiving its apple/reaction prompt tested in an isolated orchard. Queued approval/rejection, Escape cancellation, and exact persisted totals are also verified. No OS input reaches a real chat. This used simulated clicks, not a real human award.
- Original canvas-only overlay, automatic recipient, feed/drop controls, and MCP routing verified in real Electron. Headless screenshot capture was inconsistent after viewport resizing; a native preview and screen-reader check remain pending.
- Impeccable mechanical scan ran in degraded regex mode because optional parser modules were unavailable. No clean accessibility/contrast certification is inferred from it.

The restricted execution sandbox blocked local socket binding and AnyIO thread IPC. Network/process integration suites were rerun with the required local execution permission and passed. Tests never used the user's orchard or agent configuration.

## Update, 2026-12-30

- `npm run test:desktop` could exit successfully after Electron died partway, so the headless Electron result above should not be relied on for steps after a crash. The check now fails unless every assertion runs. Fixing it exposed a real defect, now corrected: switching a generic feed between agents with Tab was rejected by the backend.
- With those fixes, on Linux: 65 Python tests, 43 Node tests, and the full headless Electron check pass. The Electron check also passes in a clean Debian container on a virtual X11 display, the setup CI now uses.
- A global npm install from the packed archive, `setup claude`, `status`, `doctor`, and `uninstall` were run as a new user in that container. Existing agent configuration was preserved and backed up. The container had no desktop, so this did not exercise the app window.
- Windows, natively, in a virtual machine (Windows 11 Enterprise Evaluation build 26300, standard user rights, Node 22.24.0, Python 3.13.9, Electron 45.3.2, one 1280x800 display):
  - `npm run test:windows`: 15 of 15. Real mouse clicks and keys, with a stand-in agent recording what it received, in the classic console and Windows Terminal: exact Unicode message and Enter, minimized and maximized windows, changing the apple with the keyboard, two agents, an agent and a plain shell in separate Windows Terminal windows, a terminal closed before the click, another window taking focus, Escape, and MCP petitions that type nothing. The click tests also passed at 150% scaling.
  - Python tests, Node tests, lint, types, formatting, wheel/npm artifact and isolated-install checks pass.
  - Global install from the packed archive, `setup`, `status`, `doctor`, `uninstall`, `feed` starting the desktop, a second launch joining the first, and an occupied port. `install.ps1` under PowerShell 5.1 in a folder with a space, with only the `py` launcher available.
  - Claude Code 2.1.358 in Windows Terminal, connected to a local stand-in for the Anthropic API: OpenApple found it by its task title, chose a Pink Lady for "Fix the login page styling", and typed one submitted message. Claude Code's request contained the message and the MCP server's instructions. No model replied, so the wording of a real reaction is untested.
  - Codex 0.180.0 and Gemini CLI 0.74.1, each connected to a local stand-in for its API, open side by side in Windows Terminal: OpenApple told them apart although neither title names the agent, and each received its message as one submitted prompt. Codex's requests carried the MCP server's instructions. Gemini CLI's carried only the tool description, which also says how to react.
  - AGY 1.6.6 was installed and its window recognized, but it needs a Google sign-in before it accepts a message.
  - The tray menu's Apple list: opened and clicked with the mouse; the choice was saved.
  - Not covered: replies from a real model in any agent, delivery to AGY, several monitors, Windows 10, ARM, Narrator, a Group Policy that blocks scripts, and terminals running as administrator.

## Linux desktops, 2026-12-30

Run in containers (Arch Linux and Ubuntu 24.04) on virtual 1280x1024 displays, with real key and mouse events, real terminals, and a stand-in agent that records what it receives. No real agent or physical screen was involved.

- X11, 31 of 31 checks each: GNOME Shell 46, KDE Plasma (KWin 5.27), Cinnamon, XFCE, MATE, i3, bspwm, awesome, Qtile, xmonad (with `ewmh`), Openbox, herbstluftwm, and IceWM. They cover exact Unicode delivery, an unfocused agent, rapid clicks, Escape, focus afterwards, and MCP petitions that type nothing. Terminals: GNOME Terminal, GNOME Console, Konsole, XFCE Terminal, MATE Terminal, Kitty, Alacritty, WezTerm, Ghostty, and xterm.
- X11, on GNOME, KDE, Cinnamon, XFCE, MATE, bspwm, awesome, and i3: two agents, an agent on another workspace, a minimized agent, typing while an apple arrives, a terminal closed while the apple is held, and no focused window. On i3, which has no stacking order, OpenApple may pick an agent other than the last used one; the label names it before the click.
- Real, signed-in Claude Code and Codex in tabs of one Kitty window on Hyprland: each asked for an apple from a hidden tab, was brought forward, got its answer, and was then fed by hand under its own name.
- An agent asking for an apple brought its window and tab forward from another window, another workspace and minimized, on GNOME, KDE, Cinnamon, XFCE, MATE, i3, bspwm, awesome, Qtile, xmonad, Openbox, Fluxbox, herbstluftwm and IceWM (X11), and on Hyprland (window, tab and workspace). `dwm` ignores requests to focus a window.
- Qtile passed 14 of 15 full runs since the last fix. In one, an apple never reached the screen and was not fed; 14 repeats and a queue of 18 apples did not reproduce it.
- dwm does not let other programs change focus, so only the focused agent can be fed. Otherwise OpenApple reports the failure and types nothing.
- Wayland, 14 of 14 checks each: GNOME Shell 46, KDE Plasma (KWin 5.27 and 6), Sway, niri, COSMIC, and labwc. Petitions, the apple following the mouse, clicks, Escape, and focus afterwards. OpenApple cannot type into terminals there.
- Not covered: several monitors, fractional scaling, non-US keyboard layouts, river, and Ptyxis.

## Native checks before claiming platform support

For each claimed OS/display-server combination, record OS version, Electron/Python versions, date, result, and any limitation. Mark a platform experimental until its native run is complete.

- [ ] Clean installation from the packed npm artifact and setup in a path containing spaces.
- [ ] First startup, missing runtime, failed dependency install, stale registration, and occupied bridge port.
- [ ] Two simultaneous launches share one desktop; tray-only startup creates no review.
- [ ] Two agents submit distinct petitions; approve one and reject/cancel the other; each receives its own result.
- [ ] Close/quit while a review is pending, reconnect/restart before expiry, and restart after expiry.
- [ ] Keyboard-only review with Tab/Enter/Escape and assistive-technology announcement of the task and saved result.
- [ ] Linux Orca, macOS VoiceOver, or Windows Narrator on the corresponding platform.
- [ ] Light/dark/high-contrast modes, long task text, long agent/variety, text scaling, and smallest supported display.
- [ ] One and multiple monitors, mixed DPI, display removal, tiling compositor behavior, and 60/120 Hz motion timing.
- [ ] Reduced motion uses a quiet status change; muted and force-muted paths play no audio.
- [ ] Idle/hidden process resource use measured before making performance claims.
- [ ] Hyprland: named destination matches the intended chat; focus its message box, feed once, and confirm the agent reacts there. Switching/closing the target must abort submission. No automatic clipboard modification. Verify MCP requests reply in their originating conversation on other platforms.
- [ ] Existing config backup, repeated setup, selected-target isolation, dry-run, and uninstall verified.
- [ ] Windows PowerShell 5.1 installer, `py`-only Python environment, and macOS/Linux shell bootstrap verified natively.

## Record a short demo

Use a new `OPENAPPLE_DATA_DIR` consistently across desktop and client so no private tasks appear. Start the desktop, submit `openapple feed "Fixed the parser regression" --agent codex --variety Fuji`, show the recipient, approve once, then show `openapple status` after restart. Submit a second request and cancel it to demonstrate that the count stays unchanged. Keep the recording around 30–60 seconds and label it as a demonstration.

## Release artifact review

Run the complete commands in CONTRIBUTING.md, then inspect the CI artifacts. Verify `openapple --version`, Python package metadata, and changelog agree. The release workflow prepares artifacts for review and does not upload to npm/PyPI or create signed native applications automatically.

## Restored-flow platform acceptance

The macOS adapter has contract tests with fake OS commands, not native acceptance results. The Windows and X11 adapters passed the runs recorded above. Before promotion, test each adapter with Unicode gift text, a closed/renamed terminal, changed focus during input, denied permissions, missing utilities, multiple windows, and repeated clicks. Verify macOS Accessibility/Automation permissions and Windows execution policy/input integrity failures produce actionable errors. Confirm the terminal receives one message and the agent authors its own response. No browser or unrelated desktop app should receive direct input.
