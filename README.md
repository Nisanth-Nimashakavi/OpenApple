# OpenApple 🍎

Your coding agent did great. Feed it an apple.

OpenApple puts an apple on your cursor. Click to take a bite, with juice, stars, and a crunch, and it types a thank-you into your agent's terminal so the agent can react in its own words. It works with Claude Code, Codex, Gemini CLI, and AGY. Typing into the terminal depends on your desktop; see [support](#support-and-validation). It is the benevolent opposite of OpenWhip.

Agents can also ask for an apple themselves through MCP, but only your click records one. Claude Code and Codex do this on their own when they finish work that went well. An agent waits up to five minutes for your answer. The cultivar "buffs" are jokes: nothing here changes a model's weights, context, or abilities.

https://github.com/user-attachments/assets/00456121-17e3-476b-9f01-c222909c0b6b

## Install

You need **Node.js 22+**, **Python 3.10+** (with `venv` and `pip`), and a desktop session.

```sh
npm install -g @lordnimnim/openapple
openapple setup      # connects Claude Code, Codex, Gemini CLI and AGY
openapple            # puts an apple on your cursor and adds the tray icon
```

Restart your agent after setup so it loads the new tools. On Linux, typing into the terminal also needs `wtype` (Hyprland) or `xdotool` and `xprop` (X11). On X11 without a compositor such as `picom`, the screen turns black while an apple is out.

`setup` installs a private Python environment in `~/.openapple/runtime` and adds an `openapple` entry to each agent's MCP config, backing up any existing file first. For Codex it also adds a short, marked OpenApple section to `~/.codex/AGENTS.md`, because Codex only asks for apples when that file tells it to. No other agent's instruction files are touched.

**Upgrading from 0.3.x:** quit the old tray and restart every agent before using 0.4.0. Old processes still write the JSON ledger and must not run alongside the SQLite version. Keep the old JSON and its backup until you have checked your history.

If you installed with `sudo`, setup may ask you to run one more `sudo` command to unpack the desktop app; it prints the exact line.

To connect a single agent, preview changes, or undo them:

```sh
openapple setup codex
openapple setup codex --dry-run
openapple uninstall codex
```

Dry-run changes nothing, and works only after `setup` has run once. Existing valid config is backed up before updates. Malformed config is left untouched and produces a failing exit code. Uninstall removes OpenApple's registration and its section in Codex's `AGENTS.md`, and leaves other servers and reward history in place.

## Use

```sh
openapple feed "Fixed the failing parser" --agent codex --variety Fuji
openapple status
openapple doctor --json
openapple --help
```

Click the tray icon (or run `openapple`) to spawn the floating apple. Click or press Enter/Space to feed it; Escape/right-click drops it. Clicking the tray again drops the held apple. The original canvas animation, three crunch sounds, and simple tray menu are restored.

The apple matches the work by default: OpenApple reads the chat's terminal title (or the task you pass to `feed`) and gives, for example, a Pink Lady for UI work, a Golden Delicious for docs, or a Honeycrisp when nothing fits. The title is matched locally against a word list. To always give the same apple, open the tray menu and pick one under **Apple**; choose **Auto** there to go back. A picked apple also replaces the variety an agent asked for. While an apple is on your cursor, Up/Down changes just that one.

### The apples

| Apple | Auto gives it for | Joke buff |
| --- | --- | --- |
| 🍎 Honeycrisp | Anything that matches no other apple | Sugar Rush 🔥 |
| 🍎 Cosmic Crisp | Debugging, refactors, CI, performance | Cosmic Endurance 🛡️ |
| 🍏 Granny Smith | Linting, types, formatting, dead code | Acid Cleanse ⚡ |
| 🍎 Fuji | Features, APIs, backend, databases | Honeyed Harmony 🍯 |
| 🍏 Golden Delicious | Docs, READMEs, guides, explanations | Mellow Wisdom 📜 |
| 🍎 Pink Lady | UI, styling, design, animations | Prismatic Sparkle 🌸 |
| 🍎 Gala | Tests, scripts, renames, typos | Swift Spring 🍃 |
| 🍎 McIntosh | Legacy code, migrations, upgrades | Ancient Memory 🏛️ |
| 🍎 Envy | Releases, launches, deploys, hotfixes | Crown of Olympus 👑 |
| ✨🍏 Golden Apple | Never automatic: you pick it for legendary work | Ascended Apotheosis ✨ |

The apple changes the picture, the message, and the joke, not how the agent works.

The terminal receives only a short message such as `🍎 You get a Honeycrisp!`; the MCP server's instructions tell the agent how to react, so agents without OpenApple's MCP server respond however they like.

OpenApple automatically selects a recognized agent terminal, using the focused window first and the original recent-window/process fallback on Hyprland. Keep the intended agent terminal/tab active; OpenApple does not type while a plain shell tab is showing. On Hyprland, if more than one agent is running in the chosen terminal, the badge offers **Tab to Switch**: press Tab to move the apple to the next agent before you click. An apple requested for a specific agent (`--agent codex`) stays with that agent.

As in the original, an apple can be crunched and recorded when no agent is detected, but no keyboard message is sent in that case.

When an agent asks for an apple, OpenApple brings that agent's window and tab to the front, so you can see what you are rewarding. In the XFCE and MATE terminals, a hidden tab is found only while the terminal has a single window. On `dwm`, inside `tmux`, and on Wayland desktops other than Hyprland, the apple appears without switching windows.

For MCP, setup registers four tools: `petition_for_apple`, `feed_apple` (an alias requiring the same review), `view_orchard`, and `list_apple_varieties`. An approved petition returns the apple to the **same requesting conversation**, with the variety, celebration buff, human feedback, and an explicit request for the agent to react in its next chat message. The app does not fabricate a chat reply. Rejections, cancellation, and expiry report their actual outcome. A headless agent can reach an already-running desktop under the same user/data directory; without a desktop the tool reports unavailable and grants nothing.

Direct delivery has adapters for Hyprland (`hyprctl` + `wtype`), Linux X11 (`xdotool`), macOS (Apple events + native key events), and Windows (PowerShell + Win32 Unicode input). On other Wayland desktops, including GNOME, KDE Plasma, Sway, niri, and COSMIC, agents can ask for apples and you can award them, but OpenApple cannot type into the terminal. X11 passed checks on 13 virtual desktops, listed in [the validation notes](docs/VALIDATION.md). macOS passed native checks in Terminal and iTerm2 on macOS 14; other Mac terminals are untested. Windows passed native checks in Windows Terminal and the classic console on Windows 11. macOS asks for Automation and Accessibility permission for the app you start OpenApple from, such as Terminal; on Windows, the helper script runs with a process-only execution policy bypass, but Group Policy can still block it, and Windows blocks input into terminals running as administrator. Failures are reported without replaying the message.

Only eligible terminals are considered for direct delivery; browser chats and unrelated applications are excluded. On Windows, a terminal is recognized by an agent name in its title, or by matching its title to the console of a running agent; if a plain shell has the same title, it is skipped. Keep the intended agent input selected, and answer any permission question first, because OpenApple presses Enter after its message: terminal panes are not inspected, and multiple agent tabs in one terminal process can make the original automatic selection ambiguous. Other Wayland compositors use MCP. History records the named recipient and delivery outcome separately.

## Storage and runtime settings

SQLite holds requests, decisions, and history under `~/.openapple`. Existing `ledger.json` is imported once only if its structure and totals validate, with an exact `.pre-sqlite.bak` backup. The original JSON is retained. If totals/history disagree, startup reports the problem rather than discarding or inventing rewards; see [migration recovery](docs/ARCHITECTURE.md#legacy-recovery).

| Variable | Purpose |
| --- | --- |
| `OPENAPPLE_DATA_DIR` | Alternate data directory; must match between desktop and agents. |
| `OPENAPPLE_PYTHON` | Exact Python executable for desktop/backend development. |
| `OPENAPPLE_DESKTOP_DIR` | Desktop source/installation location for Python launch discovery. |
| `OPENAPPLE_PORT` | Loopback port, default `52199`; must match across clients. |
| `OPENAPPLE_HEADLESS=1` | Disable desktop auto-start; use an existing bridge or report unavailable. |
| `OPENAPPLE_SOUND=0` | Force celebrations muted. |
| `CODEX_HOME` | Locate Codex configuration in a non-default directory. |
| `OPENAPPLE_CLAUDE_CONFIG`, `OPENAPPLE_AGY_CONFIG`, `OPENAPPLE_CODEX_CONFIG`, `OPENAPPLE_GEMINI_CONFIG` | Override individual config file locations. |

A Python-only install provides `openapple-cli` and `openapple-server`, with no desktop assets or conflicting `openapple` command. Install the npm desktop separately for human review. An MCP-only orchard query works without a desktop.

## Support and validation

| Surface | Status |
| --- | --- |
| Python domain, MCP stdio, bridge and packaged entry points | Automated integration tests; see CI for completed runs. |
| Linux/macOS/Windows Python and Node logic | CI matrix configured; local results are in [validation notes](docs/VALIDATION.md). |
| Native desktop and chat delivery on Windows | Passed on one Windows 11 virtual machine (2026-12-30) with a stand-in agent, and with Claude Code, Codex and Gemini CLI connected to a stand-in model; see [validation notes](docs/VALIDATION.md). |
| Native desktop and chat delivery on Linux X11 | Passed on 13 virtual desktops with a stand-in agent; not yet with real agents. |
| Native desktop and chat delivery on macOS | Passed on one macOS 14 virtual machine (2026-12-31) in Terminal and iTerm2 with a stand-in agent, and with Claude Code and Codex connected to a stand-in model; not yet on a physical Mac. |
| Desktop renderer, click-to-feed and MCP reply | Automated in real Electron on Linux, with OS typing stubbed. |

Do not infer native platform validation from a passing headless test. This project uses local OS-user permissions; it does not isolate hostile code already executing as your account. The authenticated bridge binds only to loopback and never exposes an HTTP approval endpoint. Details: [architecture and trust boundary](docs/ARCHITECTURE.md).

On some Linux distributions, including recent Ubuntu, the app may stop with `The SUID sandbox helper binary was found, but is not configured correctly`. Electron's sandbox needs this one-time fix, using the `chrome-sandbox` path printed in the error:

```sh
sudo chown root:root /path/to/chrome-sandbox
sudo chmod 4755 /path/to/chrome-sandbox
```

For other failures, run `openapple doctor --json`, check `~/.openapple/desktop.log`, and confirm the desktop and agent use the same data directory and port. Never share `bridge.token` or private task history in bug reports.

An older Python launcher may still point to an editable checkout. Pulling updated source does not install new dependencies into that interpreter. Help, version, and status remain available; commands needing a missing runtime dependency print a repair command using the launcher's exact Python executable. Run that command in the indicated environment, then restart any running MCP servers. For new installations, use the npm launcher and `openapple setup` to manage the isolated runtime.

## Development

See [CONTRIBUTING.md](CONTRIBUTING.md) for reproducible setup, tests, lint/type checks, and artifact validation. [CHANGELOG.md](CHANGELOG.md) describes breaking changes; the [original review](https://github.com/Nisanth-Nimashakavi/OpenApple/blob/main/docs/QUALITY_REVIEW.md) and [fix status](https://github.com/Nisanth-Nimashakavi/OpenApple/blob/main/docs/FIX_STATUS.md) preserve the reasoning behind the changes.

MIT licensed. The apple illustration, celebrations, and local-first experience remain the heart of the project.
