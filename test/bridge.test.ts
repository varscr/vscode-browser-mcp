// Drives the real bridge.mjs over stdio against a fake extension endpoint.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const BRIDGE = join(import.meta.dir, '..', 'plugin', 'bridge.mjs');
const root = mkdtempSync(join(tmpdir(), 'vbm-bridge-'));
const instanceFile = join(root, 'instance.json');

let token = 'tok-1';
let tools = [{ name: 'open_browser_page', description: 'open', inputSchema: { type: 'object' } }];
const seen: { method?: string; auth: string | null }[] = [];

const fake = Bun.serve({
	port: 0,
	hostname: '127.0.0.1',
	async fetch(req) {
		const auth = req.headers.get('authorization');
		const msg = await req.json();
		seen.push({ method: msg.method, auth });
		if (auth !== `Bearer ${token}`) {
			return new Response('{}', { status: 401 });
		}
		if (msg.id === undefined) {
			return new Response(null, { status: 202 });
		}
		const result =
			msg.method === 'initialize' ? { protocolVersion: msg.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'vscode-browser', version: 'x' } }
			: msg.method === 'tools/list' ? { tools }
			: msg.method === 'tools/call' ? { content: [{ type: 'text', text: `called ${msg.params.name}` }] }
			: undefined;
		return Response.json({ jsonrpc: '2.0', id: msg.id, result });
	},
});

function writeInstance(t: string) {
	writeFileSync(instanceFile, JSON.stringify({ url: `http://127.0.0.1:${fake.port}/mcp`, token: t, pid: process.pid, workspaceFolders: [] }));
}

class Bridge {
	proc: ChildProcessWithoutNullStreams;
	lines: any[] = [];
	private buf = '';

	constructor(env: Record<string, string>) {
		this.proc = spawn('node', [BRIDGE], {
			env: { PATH: process.env.PATH!, HOME: root, VSCODE_BROWSER_MCP_POLL_MS: '200', VSCODE_BROWSER_MCP_RETRY_MS: '1500', ...env },
		});
		this.proc.stdout.on('data', d => {
			this.buf += d;
			let i;
			while ((i = this.buf.indexOf('\n')) >= 0) {
				this.lines.push(JSON.parse(this.buf.slice(0, i)));
				this.buf = this.buf.slice(i + 1);
			}
		});
	}

	send(msg: object) {
		this.proc.stdin.write(JSON.stringify(msg) + '\n');
	}

	async waitFor(pred: (m: any) => boolean, ms = 4000) {
		const end = Date.now() + ms;
		while (Date.now() < end) {
			const hit = this.lines.find(pred);
			if (hit) return hit;
			await Bun.sleep(25);
		}
		throw new Error('timed out; got ' + JSON.stringify(this.lines));
	}

	kill() {
		this.proc.kill();
	}
}

const init = { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } } };

describe('bridge', () => {
	let b: Bridge;
	beforeAll(() => {
		writeInstance(token);
		b = new Bridge({ VSCODE_BROWSER_MCP_INSTANCE: instanceFile });
	});
	afterAll(() => {
		b.kill();
		fake.stop();
		rmSync(root, { recursive: true, force: true });
	});

	test('initialize is forwarded with the token and advertises listChanged', async () => {
		b.send(init);
		const r = await b.waitFor(m => m.id === 1);
		expect(r.result.serverInfo.name).toBe('vscode-browser');
		expect(r.result.capabilities.tools.listChanged).toBe(true);
		expect(seen.find(s => s.method === 'initialize')?.auth).toBe('Bearer tok-1');
	});

	test('tools/list and tools/call are relayed', async () => {
		b.send({ jsonrpc: '2.0', method: 'notifications/initialized' });
		b.send({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} });
		expect((await b.waitFor(m => m.id === 2)).result.tools.map((t: any) => t.name)).toEqual(['open_browser_page']);
		b.send({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'read_page', arguments: {} } });
		expect((await b.waitFor(m => m.id === 3)).result.content[0].text).toBe('called read_page');
	});

	test('a changed tool set emits exactly one list_changed', async () => {
		tools = [...tools, { name: 'read_page', description: 'read', inputSchema: { type: 'object' } }];
		await b.waitFor(m => m.method === 'notifications/tools/list_changed');
		await Bun.sleep(600); // several more polls with no change
		expect(b.lines.filter(m => m.method === 'notifications/tools/list_changed').length).toBe(1);
	});

	test('a new token after a VS Code reload is picked up', async () => {
		token = 'tok-2';
		writeInstance(token);
		b.send({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'read_page', arguments: {} } });
		expect((await b.waitFor(m => m.id === 4)).result.content[0].text).toBe('called read_page');
	});
});

describe('bridge without VS Code', () => {
	test('still initializes, lists no tools, and errors on calls', async () => {
		const b = new Bridge({ VSCODE_BROWSER_MCP_INSTANCE: join(root, 'missing.json') });
		try {
			b.send(init);
			const r = await b.waitFor(m => m.id === 1);
			expect(r.result.capabilities.tools.listChanged).toBe(true);
			b.send({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} });
			expect((await b.waitFor(m => m.id === 2)).result.tools).toEqual([]);
			b.send({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'read_page', arguments: {} } });
			expect((await b.waitFor(m => m.id === 3)).error.message).toContain('not reachable');
		} finally {
			b.kill();
		}
	});
});
