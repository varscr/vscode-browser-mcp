import * as http from 'node:http';
import * as vscode from 'vscode';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { CallToolRequestSchema, ListToolsRequestSchema, type CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { toMcpContent } from './content';
import { hasSharedPages, MODE_LABEL, refusal, type Mode } from './modes';
import { PERMISSIONS_FILE, readPermissions } from './permissions';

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
4. Each window is in Browse mode (look around, no changes) or Can edit mode. The user's permissions file
   decides what each mode allows. If a call is refused, ask the user; never work around it or edit that file.

A cancelled call means the user declined the confirmation.`;

export function browserTools(): readonly vscode.LanguageModelToolInformation[] {
	return vscode.lm.tools.filter(t => BROWSER_TOOL_IDS.has(t.name));
}

// True while at least one page is shared with the agent in this window.
export async function pagesShared(): Promise<boolean> {
	if (!browserTools().some(t => t.name === 'list_browser_pages')) {
		return false;
	}
	const result = await vscode.lm.invokeTool('list_browser_pages', { input: {}, toolInvocationToken: undefined });
	return toMcpContent(result.content).some(c => c.type === 'text' && hasSharedPages(c.text));
}

// Why this call is refused, or undefined when the permissions file allows it.
function checkPermissions(name: string, input: Record<string, unknown>, mode: Mode): string | undefined {
	let reason: string | undefined;
	try {
		reason = refusal(readPermissions()[mode], name, input);
	} catch (err) {
		return `Refused: the permissions file ${PERMISSIONS_FILE} can't be used (${err instanceof Error ? err.message : err}). ` +
			'Ask the user to fix it; do not edit it yourself.';
	}
	if (!reason) {
		return undefined;
	}
	const fix = mode === 'browse'
		? 'click "Browser MCP" in the VS Code status bar and pick "Can edit"'
		: `change ${PERMISSIONS_FILE}`;
	return `Refused: this VS Code window is in ${MODE_LABEL[mode]} mode and ${reason}. Don't work around it or edit the ` +
		`permissions file yourself. If the action is needed, ask the user to ${fix}.`;
}

async function callTool(name: string, input: Record<string, unknown>, mode: Mode, signal: AbortSignal): Promise<CallToolResult> {
	if (!BROWSER_TOOL_IDS.has(name)) {
		return { isError: true, content: [{ type: 'text', text: `Unknown tool: ${name}` }] };
	}
	const refused = checkPermissions(name, input, mode);
	if (refused) {
		return { isError: true, content: [{ type: 'text', text: refused }] };
	}
	if (!browserTools().some(t => t.name === name)) {
		return {
			isError: true,
			content: [{
				type: 'text',
				text: `'${name}' is not available in VS Code right now. Check that 'workbench.browser.enableChatTools' ` +
					`is on, then open the integrated browser and click "Share with Agent".`,
			}],
		};
	}
	const cts = new vscode.CancellationTokenSource();
	const onAbort = () => cts.cancel();
	signal.addEventListener('abort', onAbort);
	try {
		const result = await vscode.lm.invokeTool(name, { input, toolInvocationToken: undefined }, cts.token);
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

// VS Code drops most browser tools while page sharing is unavailable (setting off, still starting up).
// Listing the last-seen schemas too keeps Claude Code's tool list stable; calling an absent one returns a hint.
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

function buildMcpServer(version: string, cache: vscode.Memento, getMode: () => Mode): Server {
	const server = new Server({ name: 'vscode-browser', version }, { capabilities: { tools: {} }, instructions: INSTRUCTIONS });
	server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: listTools(cache) }));
	server.setRequestHandler(CallToolRequestSchema, (req, extra) =>
		callTool(req.params.name, req.params.arguments ?? {}, getMode(), extra.signal));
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
		private readonly getMode: () => Mode,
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
			const mcp = buildMcpServer(this.version, this.cache, this.getMode);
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
