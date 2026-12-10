# vscode-browser

Lets Claude Code read and drive pages open in **VS Code's built-in browser**, including ones you're already logged in to,
so you don't have to send screenshots.

> **Needs the VS Code extension too.** This plugin only relays calls; the extension, inside VS Code, does the work.
> Without it, Claude gets no browser tools.

## Install

You need VS Code 1.118+ and `node` on your PATH. Tested on Linux.

1. Download `vscode-browser-mcp.vsix` from the [latest release](https://github.com/varscr/vscode-browser-mcp/releases/latest)
   and install it:
   ```bash
   code --install-extension vscode-browser-mcp.vsix
   ```
2. Install this plugin, for example:
   ```bash
   claude plugin marketplace add varscr/vscode-browser-mcp
   claude plugin install vscode-browser@varscr
   ```
3. Run **Developer: Reload Window** in VS Code, then start Claude Code from a **new** terminal in that window.

## Use

1. In VS Code's browser tab, click **Share with Agent**.
2. Pick what Claude may do: **Browse** (look around, no changes) or **Can edit** (everything).
   The choice covers the whole window, including pages you share later.
3. Ask: "read the page I have open in VS Code".

`~/.vscode-browser-mcp.json` holds the starting mode and what each mode allows. Open it with *Browser MCP: Open Permissions
File*.

## What it runs and can access

- **Runs:** `node bridge.mjs`, a small script with no dependencies. No hooks and no install scripts.
- **Reads:** the extension's instance files in VS Code's `globalStorage` folder, which hold a local address and a token.
- **Connects to:** the extension on `127.0.0.1` only. The plugin and the extension make no other network calls.
- **Can reach:** only browser pages you have shared. What Claude reads there goes into your Claude Code conversation.
- **Can change:** in Can edit mode Claude can click, type and submit as you on those pages. VS Code still asks before
  opening a page, going to a URL or running Playwright code.

Browse mode judges a click by the description Claude writes, so treat it as a guardrail, not a lock. For sensitive sites,
sign in with a view-only account.

Source, security model and docs: [varscr/vscode-browser-mcp](https://github.com/varscr/vscode-browser-mcp). MIT.
