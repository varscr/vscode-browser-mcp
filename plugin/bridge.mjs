#!/usr/bin/env node
// stdio MCP server for Claude Code that relays every message to the VS Code extension's
// loopback HTTP endpoint. Zero dependencies: Claude Code runs it with plain node.
import { createInterface } from 'node:readline';
import { resolveEndpoint } from './lib/resolve.mjs';

const VERSION = '0.1.0';
// A window reload restarts the server on a new port + token. Env overrides exist for tests.
const RETRY_FOR_MS = Number(process.env.VSCODE_BROWSER_MCP_RETRY_MS ?? 15_000);
const POLL_MS = Number(process.env.VSCODE_BROWSER_MCP_POLL_MS ?? 5_000);
const POLL_ID = '__bridge_poll__';

let endpoint = resolveEndpoint();
let initialized = false;
let lastToolsSignature;

function write(message) {
	process.stdout.write(JSON.stringify(message) + '\n');
}

function logErr(...args) {
	process.stderr.write(`[vscode-browser bridge] ${args.join(' ')}\n`);
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

function parseBody(text, contentType) {
	if (!text) {
		return [];
	}
	if (contentType?.includes('text/event-stream')) {
		return text.split('\n').filter(l => l.startsWith('data:')).map(l => JSON.parse(l.slice(5).trim()));
	}
	const parsed = JSON.parse(text);
	return Array.isArray(parsed) ? parsed : [parsed];
}

async function post(message) {
	const res = await fetch(endpoint.url, {
		method: 'POST',
		headers: {
			'content-type': 'application/json',
			accept: 'application/json, text/event-stream',
			authorization: `Bearer ${endpoint.token}`,
		},
		body: JSON.stringify(message),
	});
	if (res.status === 401 || res.status === 403) {
		throw new Error(`auth ${res.status}`);
	}
	return parseBody(await res.text(), res.headers.get('content-type'));
}

let everConnected = false;

// Retries across a VS Code reload by re-reading the instance file. With no VS Code ever seen it
// fails fast, so Claude Code's startup isn't held up outside VS Code.
async function forward(message, { retry = true } = {}) {
	const deadline = Date.now() + RETRY_FOR_MS;
	for (;;) {
		endpoint ??= resolveEndpoint();
		if (endpoint) {
			try {
				const replies = await post(message);
				everConnected = true;
				return replies;
			} catch (err) {
				logErr('request failed:', err.message);
				endpoint = undefined;
			}
		}
		if (!retry || !everConnected || Date.now() >= deadline) {
			return undefined;
		}
		await sleep(1000);
	}
}

function signature(tools) {
	return JSON.stringify((tools ?? []).map(t => t.name).sort());
}

async function handle(message) {
	const isRequest = message.id !== undefined && message.method;
	if (message.method === 'notifications/initialized') {
		initialized = true;
	}
	const replies = await forward(message, { retry: !!isRequest });

	if (!isRequest) {
		return; // notifications: nothing to send back
	}
	if (!replies) {
		if (message.method === 'initialize') {
			// VS Code isn't reachable yet: still come up, the poll announces tools once it is.
			return write({
				jsonrpc: '2.0',
				id: message.id,
				result: {
					protocolVersion: message.params?.protocolVersion,
					capabilities: { tools: { listChanged: true } },
					serverInfo: { name: 'vscode-browser', version: VERSION },
					instructions: 'VS Code Browser MCP is not reachable yet. It needs the VS Code extension running in the window this terminal belongs to.',
				},
			});
		}
		if (message.method === 'tools/list') {
			lastToolsSignature = signature([]);
			return write({ jsonrpc: '2.0', id: message.id, result: { tools: [] } });
		}
		return write({
			jsonrpc: '2.0',
			id: message.id,
			error: { code: -32603, message: 'VS Code Browser MCP is not reachable. Is VS Code open with the extension installed?' },
		});
	}
	for (const reply of replies) {
		if (message.method === 'initialize' && reply.result) {
			reply.result.capabilities = { ...reply.result.capabilities, tools: { ...reply.result.capabilities?.tools, listChanged: true } };
		}
		if (message.method === 'tools/list' && reply.result) {
			lastToolsSignature = signature(reply.result.tools);
		}
		write(reply);
	}
}

// The extension server is stateless and can't push, so the bridge watches the tool list and
// tells Claude Code when it changes. Only a real change triggers a notification.
async function poll() {
	if (!initialized || lastToolsSignature === undefined) {
		return;
	}
	const replies = await forward({ jsonrpc: '2.0', id: POLL_ID, method: 'tools/list', params: {} }, { retry: false });
	const tools = replies?.find(r => r.id === POLL_ID)?.result?.tools;
	if (tools && signature(tools) !== lastToolsSignature) {
		lastToolsSignature = signature(tools);
		write({ jsonrpc: '2.0', method: 'notifications/tools/list_changed' });
	}
}

const timer = setInterval(() => void poll().catch(err => logErr('poll failed:', err.message)), POLL_MS);

const rl = createInterface({ input: process.stdin });
rl.on('line', line => {
	if (!line.trim()) {
		return;
	}
	let message;
	try {
		message = JSON.parse(line);
	} catch {
		return write({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
	}
	void handle(message).catch(err => {
		logErr('handler failed:', err.message);
		if (message.id !== undefined) {
			write({ jsonrpc: '2.0', id: message.id, error: { code: -32603, message: err.message } });
		}
	});
});
rl.on('close', () => {
	clearInterval(timer);
	process.exit(0);
});
