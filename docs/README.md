# docs

Learning material for this repo. Start with the diagram, then use the folder map to find the code behind each box.

| File | What it shows |
|---|---|
| [`diagrams/architecture.html`](diagrams/architecture.html) | How a Claude Code tool call reaches VS Code's browser, and how the bridge finds the right window. Open it in a browser. |

## Folder map

```
vscode-browser-mcp/
├── extension/                  VS Code extension. Runs inside VS Code.
│   ├── src/extension.ts        Starts up: picks a port + token, writes the instance file, sets the terminal env var, status bar
│   ├── src/server.ts           The MCP server on 127.0.0.1. Checks the token, then calls vscode.lm.invokeTool
│   ├── permissions.json        Default permissions, copied to ~/.vscode-browser-mcp.json on first run
│   ├── src/permissions.ts      Creates and reads that file
│   ├── src/modes.ts            Browse / Can edit: checks each call against the permissions
│   ├── src/content.ts          Converts VS Code tool results (text, images) into MCP content blocks
│   ├── esbuild.mjs             Bundles src/ into dist/extension.js
│   └── dist/                   Build output: extension.js and the installable .vsix
├── plugin/                     Claude Code plugin. Runs in your terminal.
│   ├── bridge.mjs              stdio ↔ HTTP relay that Claude Code starts with `node` (zero dependencies)
│   ├── lib/resolve.mjs         Picks which VS Code window to talk to
│   ├── .claude-plugin/plugin.json  Tells Claude Code to run bridge.mjs as the `vscode-browser` MCP server
│   └── skills/vscode-browser/  The skill: how Claude should use the tools, plus the safety rules
├── .claude-plugin/marketplace.json  Local marketplace "varscr" so `claude plugin install` finds plugin/
├── test/                       bun tests: content conversion, window resolution, bridge over stdio
└── docs/                       This folder
```

**Why two parts?** VS Code's browser tools exist only inside VS Code's process, and Claude Code only
speaks MCP to processes it starts. The extension exposes the tools over local HTTP, and the bridge
connects the two.
