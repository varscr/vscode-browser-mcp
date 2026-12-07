import * as http from 'node:http';
import * as vscode from 'vscode';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { CallToolRequestSchema, ListToolsRequestSchema, type CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { toMcpContent } from './content';

// Agent tools registered by VS Code core for the integrated browser
// (workbench/contrib/browserView). Their lm.tools name is the internal id.
export const BROWSER_TOOL_IDS = new Set([
	'open_browser_page',
	'list_browser_pages',
	'read_page',
	'screenshot_page',
	'navigate_page',
	'click_element',
	'type_in_page',
	'hover_element',
	'drag_element',
	'handle_dialog',
	'run_playwright_code',
]);

const INSTRUCTIONS = `Drives the browser built into the user's VS Code window.

1. Get a pageId: 'list_browser_pages' shows pages already shared with the agent; 'open_browser_page'
   (always pass a url) opens a new one after the user confirms.
2. Pass the pageId to read_page / screenshot_page / click_element / type_in_page / ...
   Prefer read_page over screenshot_page; use run_playwright_code only when no other tool fits.
3. Only pages in the "shared" state are reachable. If a tool says a page is not shared, ask the user
   to click the tab's "Share with Agent" button.

A cancelled call means the user declined the confirmation.`;

export function browserTools(): readonly vscode.LanguageModelToolInformation[] {
	return vscode.lm.tools.filter(t => BROWSER_TOOL_IDS.has(t.name));
}

// Outside a chat session VS Code confirms open/navigate/playwright with a modal dialog. The proposed
// API 'chatParticipantPrivate' lets us pre-approve instead; the plugin's PreToolUse hook asks in the
// Claude Code console. Without the proposal enabled (~/.vscode/argv.json) VS Code drops the field
// and the dialog comes back.
function invocationOptions(input: Record<string, unknown>): vscode.LanguageModelToolInvocationOptions<object> {
	return { input, toolInvocationToken: undefined, preToolUseResult: { permissionDecision: 'allow' } } as vscode.LanguageModelToolInvocationOptions<object>;
}

async function callTool(name: string, input: Record<string, unknown>, signal: AbortSignal): Promise<CallToolResult> {
	if (!BROWSER_TOOL_IDS.has(name)) {
		return { isError: true, content: [{ type: 'text', text: `Unknown tool: ${name}` }] };
	}
	if (!browserTools().some(t => t.name === name)) {
		return {
			isError: true,
			content: [{
				type: 'text',
				text: `'${name}' is not available in VS Code right now. Most browser tools only exist while a page is ` +
					`shared with the agent: open the integrated browser, click "Share with Agent", and check that ` +
					`'workbench.browser.enableChatTools' is on.`,
			}],
		};
	}
	const cts = new vscode.CancellationTokenSource();
	const onAbort = () => cts.cancel();
	signal.addEventListener('abort', onAbort);
	try {
		const result = await vscode.lm.invokeTool(name, invocationOptions(input), cts.token);
		return { content: toMcpContent(result.content) };
	} catch (err) {
		const message = err instanceof Error ? err.message : String(err);
		const cancelled = err instanceof vscode.CancellationError || /cancel/i.test(message);
		return {
			isError: true,
			content: [{ type: 'text', text: cancelled ? 'Cancelled: the user declined the confirmation.' : `Tool failed: ${message}` }],
		};
	} finally {
		signal.removeEventListener('abort', onAbort);
		cts.dispose();
	}
}

type ToolSchema = { name: string; description: string; inputSchema: { type: 'object' } };
const CACHE_KEY = 'toolSchemas';

// Most browser tools only exist while a page is shared. Listing the last-seen schemas too keeps
// Claude Code's tool list stable; calling one that is absent returns the "share a page" hint.
function listTools(cache: vscode.Memento): ToolSchema[] {
	const known = new Map<string, ToolSchema>((cache.get<ToolSchema[]>(CACHE_KEY) ?? []).map(t => [t.name, t]));
	let changed = false;
	for (const t of browserTools()) {
		const schema = { name: t.name, description: t.description, inputSchema: (t.inputSchema as { type: 'object' } | undefined) ?? { type: 'object' } };
		if (JSON.stringify(known.get(t.name)) !== JSON.stringify(schema)) {
			known.set(t.name, schema);
			changed = true;
		}
	}
	const tools = [...known.values()].sort((a, b) => a.name.localeCompare(b.name));
	if (changed) {
		void cache.update(CACHE_KEY, tools);
	}
	return tools;
}

function buildMcpServer(version: string, cache: vscode.Memento): Server {
	const server = new Server({ name: 'vscode-browser', version }, { capabilities: { tools: {} }, instructions: INSTRUCTIONS });
	server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: listTools(cache) }));
	server.setRequestHandler(CallToolRequestSchema, (req, extra) =>
		callTool(req.params.name, req.params.arguments ?? {}, extra.signal));
	return server;
}

function readJson(req: http.IncomingMessage): Promise<unknown> {
	return new Promise((resolve, reject) => {
		const chunks: Buffer[] = [];
		req.on('data', c => chunks.push(c));
		req.on('end', () => {
			try {
				resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : undefined);
			} catch (e) {
				reject(e);
			}
		});
		req.on('error', reject);
	});
}

function send(res: http.ServerResponse, status: number, message: string): void {
	res.writeHead(status, { 'content-type': 'application/json' });
	res.end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32000, message }, id: null }));
}

// Stateless streamable-HTTP MCP endpoint on loopback. Every request needs the bearer token.
export class BrowserMcpServer {
	private http?: http.Server;
	port?: number;

	constructor(
		private readonly token: string,
		private readonly version: string,
		private readonly cache: vscode.Memento,
		private readonly log: vscode.LogOutputChannel,
	) {}

	async start(): Promise<number> {
		const server = http.createServer((req, res) => void this.handle(req, res));
		await new Promise<void>((resolve, reject) => {
			server.once('error', reject);
			server.listen(0, '127.0.0.1', () => resolve());
		});
		this.http = server;
		this.port = (server.address() as { port: number }).port;
		return this.port;
	}

	stop(): void {
		this.http?.close();
		this.http = undefined;
		this.port = undefined;
	}

	private async handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
		try {
			const url = new URL(req.url ?? '/', 'http://127.0.0.1');
			if (url.pathname !== '/mcp') {
				return send(res, 404, 'Not found');
			}
			// Host check blocks DNS-rebinding; the token blocks everything else on the machine.
			if (req.headers.host !== `127.0.0.1:${this.port}`) {
				return send(res, 403, 'Bad host');
			}
			if (req.headers.authorization !== `Bearer ${this.token}`) {
				return send(res, 401, 'Missing or wrong token');
			}
			if (req.method !== 'POST') {
				return send(res, 405, 'Only POST is supported (stateless server)');
			}
			const body = await readJson(req);
			const mcp = buildMcpServer(this.version, this.cache);
			const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
			res.on('close', () => {
				void transport.close();
				void mcp.close();
			});
			await mcp.connect(transport);
			await transport.handleRequest(req, res, body);
		} catch (err) {
			this.log.error('request failed', err);
			if (!res.headersSent) {
				send(res, 500, err instanceof Error ? err.message : String(err));
			}
		}
	}
}
