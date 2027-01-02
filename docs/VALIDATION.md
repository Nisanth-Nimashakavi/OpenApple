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

## macOS, 2026-12-31

One macOS 14 (Intel) virtual machine with a 1280x800 display, real mouse and key events, and stand-in agents that record what they receive.

- Terminal and iTerm2: a hand-fed apple arrives as one exact Unicode message with Enter, with two agents open, in tabs, in full screen, from another Space, from a hidden app, and beside finished tabs that share a tty. Agents asking from a hidden iTerm2 tab are brought forward. Escape returns the keyboard to the terminal.
- Missing Automation and Accessibility permission, a chat closed before the click, closing the error message, and quitting while one is open. Switching to another window or app while a message is typed stops it, and the rest goes nowhere.
- Claude Code 2.1.358 and Codex 0.180.0, connected to a local stand-in for their APIs, side by side in Terminal and in tabs of one iTerm2 window: each was fed by hand under its own name, and each asked for an apple from a hidden window or tab, was brought forward, and got its answer. A minimized Claude was restored. While Codex was asking for permission, feeding it was refused. No model replied, so the wording of a real reaction is untested.
- Kitty, Ghostty, Alacritty, and WezTerm need graphics support the machine lacks. OpenApple reads them through Accessibility; that route passed the same feeding and asking checks with Terminal in their place.
- Not covered: signed-in agents, those four terminals themselves, a physical Mac, Apple silicon, several monitors, and VoiceOver.

## Tab titles in Ghostty and WezTerm, 2026-12-31

OpenApple gives a tab a made-up title for a moment to find it. Ghostty and WezTerm cannot restore a replaced title, so OpenApple writes the old one back; a hidden tab gets its agent's name until the agent sets its own.

- On Linux (Openbox), two agents in two tabs of one window: hand-feeding one, and the other asking from the front tab and from the hidden one, left no made-up title. 8 of 8 checks passed in each; without the fix, the asking checks failed in Ghostty and four checks failed in WezTerm. The general checks passed 31 of 31 in both, and in WezTerm under i3.
- Kitty, Alacritty, xterm, Foot, GNOME Terminal, GNOME Console, MATE Terminal, and Xfce Terminal restore titles themselves.
- On macOS, Terminal, which does not restore them either, took Ghostty's place: an agent asking from behind another window came to the front and kept its title. Ghostty and WezTerm themselves are untested there.

## Agents whose titles mention another one, 2026-12-31

Titles such as "Compare Claude and Codex" used to decide the name on the apple. OpenApple now goes by the processes in that terminal, and by the title only for agents that run elsewhere, as over ssh.

- Linux: two tabs with misleading titles were named correctly in Ghostty, WezTerm, GNOME Console, and Ptyxis. The general checks passed 31 of 31 in 11 combinations of terminal and window manager. Ptyxis ran with a stand-in for `systemd-run`.
- Windows: two full runs passed 15 of 15. An earlier run failed one check on a busy machine and left its stand-in agent open, which then took the apples of the next run; after a restart all passed.
- macOS: two windows with misleading titles were named correctly and got exactly their own message, in Terminal and on the Accessibility route with Terminal in place of the others. Switching windows while a long message was typed stopped it every time. On that route, up to 9 characters that macOS had already queued still reached the other window, and Enter was never sent. Asking the terminal for its focused window before each key did not lower that, so it was left out.

## Error messages, 2026-12-31

An error while an apple is held can be closed with the mouse without awarding the apple, which then returns: Windows 11, macOS 14, Hyprland, GNOME, KDE Plasma, Cinnamon, XFCE, MATE, i3, bspwm, awesome, Qtile, Openbox, Fluxbox, and IceWM, and with the keyboard on Sway, labwc, and niri.

Windows, 17 full runs of `npm run test:windows` that day before the last fix: 15 passed 15 of 15. In one, Windows Terminal opened a test tab in the wrong window. In one, and once more right after Windows started, a backend call was reported as timed out. In the second case the app itself had stood still for 15 seconds and took an answer that was already there for a missing one, which is fixed; two cold starts passed afterwards. With the final code, two full runs passed 15 of 15. Twice in one session just before, the desktop did not come up within the check's 25 seconds, for no reason found; more than 30 starts after restarts, fresh copies, and with a cold disk took one to four seconds. The app had logged no error, and neither had Windows. The likely cause is the test computer's storage, where Intel VMD appears to lose completion interrupts: its kernel logged requests that waited 30 seconds that day, and in a later measurement a single small read took 3 seconds without being logged. This was not proven for those two starts. A further 80 starts in a row all succeeded, 40 of them with the machine held to one processor core (1.7 seconds at most); at about a third of a core it took four seconds.

## Agents asking by themselves, 2027-01-02

Real, signed-in Claude Code 2.1.358 (Opus 5.6) and Codex 0.180.0 on Linux used the real MCP server with the desktop replaced by a fixed answer, so this covers when an agent asks, not the apple on the screen. Claude Code ran without personal instructions.

- Claude Code, final wording: asked once after both bug fixes, and not after a question, a rename, or being fed an apple. Close earlier wordings gave the same result in every run, including one new feature. It accepted "no" and no answer without asking again.
- With the 0.4.1 instructions, Claude Code did not ask after the same bug fix (one run).
- Codex did not ask by itself after the bug fix with any wording, although it showed its model the first 200 characters or so of the instructions. It asked when the prompt told it to.
- With OpenApple's section in the test folder's `AGENTS.md`, Codex asked once after each of five bug fixes and one new feature, and not after a question, a rename, or being fed an apple. Setup writes the same section to `~/.codex/AGENTS.md`; that location was not tried with a signed-in Codex. It accepted "no" and no answer without asking again.
- Gemini CLI and AGY were not tested.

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

The macOS, Windows, and X11 adapters passed the runs recorded above. Before promotion, test each adapter with Unicode gift text, a closed/renamed terminal, changed focus during input, denied permissions, missing utilities, multiple windows, and repeated clicks. Verify macOS Accessibility/Automation permissions and Windows execution policy/input integrity failures produce actionable errors. Confirm the terminal receives one message and the agent authors its own response. No browser or unrelated desktop app should receive direct input.
