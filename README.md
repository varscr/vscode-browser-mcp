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

```bash
git clone https://github.com/varscr/vscode-browser-mcp && cd vscode-browser-mcp
cd extension && bun install && bun run build && bun run package
code --install-extension dist/vscode-browser-mcp.vsix && cd ..
claude plugin marketplace add "$PWD"
claude plugin install vscode-browser@varscr
```

The plugin installs at user scope, so every Claude Code session on the machine gets it.
Plugin edits apply on the next session or `/reload-plugins`, because a local marketplace is read in place.
Extension edits need a rebuild, `code --install-extension …`, then **Developer: Reload Window**.

## Use

1. In VS Code's browser tab, click **Share with Agent**. Only shared pages are reachable.
2. Start Claude from a terminal in that VS Code window. `/mcp` shows `vscode-browser` connected.
3. Ask: "read the page I have open in VS Code". Claude calls `list_browser_pages`, then `read_page`.

Status bar: **Browser MCP** (click for status, logged to the "Browser MCP" output channel).
Commands: *Browser MCP: Show Status / Restart Server / Stop Server*.

## Tools

These are VS Code's own: `list_browser_pages`, `open_browser_page`, `read_page`, `screenshot_page`, `navigate_page`,
`click_element`, `type_in_page`, `hover_element`, `drag_element`, `handle_dialog`, `run_playwright_code`.
Most of them exist only while a page is shared. The extension remembers their schemas so Claude's tool list
stays stable, and the bridge sends `tools/list_changed` when the set changes.

## Security model

- Loopback only, random port, 256-bit bearer token regenerated on every start, Host header checked
  (blocks DNS rebinding), files are 0600 in a 0700 directory. No outbound network calls.
- VS Code's own gates stay in place: only **shared** pages are reachable; opening a page, navigating to a URL
  and `run_playwright_code` each show a VS Code confirmation dialog.
- The plugin has no `PreToolUse` hook (by design: sharing a page is the permission).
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
