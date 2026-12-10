# vscode-browser-mcp

Lets Claude Code read and drive pages in **VS Code's built-in browser**: the tab where you're already
logged in to Auth0, the CRM or a local dev server. Claude reads the page itself instead of you sending
screenshots.

VS Code (1.110+) ships agent browser tools (`read_page`, `click_element`, …) that only Copilot can use.
This repo has two parts that hand them to Claude Code:

```
Claude Code ─stdio─▶ plugin/bridge.mjs ─HTTP + token─▶ extension (inside VS Code) ─▶ vscode.lm.invokeTool ─▶ browser
```

| Part | What it does |
|---|---|
| `extension/` | VS Code extension. Runs an MCP server on `127.0.0.1:<random port>`, writes `{url, token}` to an instance file (0600) in its globalStorage, and sets `VSCODE_BROWSER_MCP_INSTANCE` in that window's terminals. |
| `plugin/` | Claude Code plugin: `bridge.mjs` (zero-dependency stdio proxy that finds the right window and relays calls) plus the `vscode-browser` skill (how Claude should use it, and the safety rules). |

## Install (once)

Without building: install the `.vsix` from the [latest release](https://github.com/varscr/vscode-browser-mcp/releases/latest), then

```bash
code --install-extension vscode-browser-mcp.vsix
claude plugin marketplace add varscr/vscode-browser-mcp
claude plugin install vscode-browser@varscr
```

From source:

```bash
git clone https://github.com/varscr/vscode-browser-mcp && cd vscode-browser-mcp
cd extension && bun install && bun run build && bun run package
code --install-extension dist/vscode-browser-mcp.vsix && cd ..
claude plugin marketplace add "$PWD"
claude plugin install vscode-browser@varscr
```

The plugin installs at user scope, so every Claude Code session on the machine gets it.
Claude Code runs an installed copy of the plugin. After a plugin edit: bump `version` in `plugin/.claude-plugin/plugin.json`,
run `claude plugin update vscode-browser@varscr`, then start a new session.
Extension edits need a rebuild, `code --install-extension …`, then **Developer: Reload Window**.

## Use

1. In VS Code's browser tab, click **Share with Agent**. Only shared pages are reachable.
2. Start Claude from a terminal in that VS Code window. `/mcp` shows `vscode-browser` connected.
3. Ask: "read the page I have open in VS Code". Claude calls `list_browser_pages`, then `read_page`.

Commands: *Browser MCP: Choose Mode / Open Permissions File / Show Status / Restart Server / Stop Server*. Status is logged to the
"Browser MCP" output channel.

## Modes

When you share the first page in a window, a VS Code pop-up asks what Claude may do (Esc means Browse). The choice covers the whole
window: **pages you share after that get the same mode without asking**. The status bar shows the mode, and clicking there changes it. It resets when the window reloads or no page is shared.

One file decides all of this: `~/.vscode-browser-mcp.json`. It is created on first run from
[`extension/permissions.json`](extension/permissions.json); open it with *Browser MCP: Open Permissions File*. Edits apply
to the next call, no reload needed (`defaultMode`: the next time you start sharing).

| Key | Meaning |
|---|---|
| `defaultMode` | `"ask"` shows the pop-up; `"browse"` or `"edit"` starts in that mode without asking |
| `browse` / `edit` → `tools` | the tools that mode may use; anything not listed is refused |
| → `blockedClicks` | refuse a click when its description or selector has one of these words, or it has no description; leave out for no limit |
| → `typeOnlyIn` | type only in fields described with one of these words (and no `blockedClicks` word); leave out for no limit |

A mode without `run_playwright_code` can only open http(s) URLs. If the file is missing or has a mistake, every call is refused until it is fixed. VS Code's own confirmations (see Security model) still appear.

As shipped:

| | Browse | Can edit |
|---|---|---|
| Read, screenshot, hover, open pages, go to URLs | yes | yes |
| Click links, tabs, menus | yes | yes |
| Click save, create, submit, send, delete, toggles… | refused | yes |
| Type | search and filter boxes only | yes |
| Drag, answer page dialogs, run Playwright code | refused | yes |

Browse is a guardrail, not a lock: it judges a click by the description Claude writes, so a vague button
("Continue") or a badly described one can slip through. For sensitive sites, sign in with a view-only account.

## Tools

These are VS Code's own: `list_browser_pages`, `open_browser_page`, `read_page`, `screenshot_page`, `navigate_page`,
`click_element`, `type_in_page`, `hover_element`, `drag_element`, `handle_dialog`, `run_playwright_code`.
VS Code drops most of them while page sharing is unavailable (`workbench.browser.enableChatTools` off). The extension remembers their schemas so Claude's tool list
stays stable, and the bridge sends `tools/list_changed` when the set changes.

## Security model

- Loopback only, random port, 256-bit bearer token regenerated on every start, Host header checked
  (blocks DNS rebinding), files are 0600 in a 0700 directory. No outbound network calls.
- VS Code's own gates stay in place: only **shared** pages are reachable; opening a page, navigating to a URL
  and `run_playwright_code` each show a VS Code confirmation dialog.
- The permissions file is enforced in the extension, before VS Code's tools are called (see Modes). It is an ordinary
  file: an agent allowed to edit files in your home folder could change it.
- The skill tells Claude to ask before any save/create/submit/send/delete click and never to type secrets.

## Which window?

1. `VSCODE_BROWSER_MCP_INSTANCE`, set in terminals opened *after* the extension started. Older terminals need a relaunch.
2. Otherwise, the window whose workspace folder contains Claude's working directory (deepest folder wins).
3. Otherwise, the newest live window.

## Develop

```bash
bun test                      # content conversion, window resolution, bridge over stdio vs a fake server
cd extension && bun run typecheck && bun run build
```

## License

MIT, see [LICENSE](LICENSE).
