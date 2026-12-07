import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { BrowserMcpServer, browserTools } from './server';

// Terminals in this window get this variable so the Claude Code bridge finds this window's server.
const INSTANCE_ENV = 'VSCODE_BROWSER_MCP_INSTANCE';

let server: BrowserMcpServer | undefined;
let instanceFile: string;
let statusItem: vscode.StatusBarItem;
let log: vscode.LogOutputChannel;
let version: string;
let cache: vscode.Memento;

// Stable across reloads of the same window, so the terminal env var stays valid.
function windowKey(): string {
	const id = vscode.workspace.workspaceFile?.toString()
		?? vscode.workspace.workspaceFolders?.map(f => f.uri.toString()).join('|')
		?? `empty-${vscode.env.sessionId}`;
	return crypto.createHash('sha256').update(id).digest('hex').slice(0, 16);
}

function writeInstance(url: string, token: string): void {
	fs.mkdirSync(path.dirname(instanceFile), { recursive: true, mode: 0o700 });
	const info = {
		url,
		token,
		pid: process.pid,
		workspaceFolders: vscode.workspace.workspaceFolders?.map(f => f.uri.fsPath) ?? [],
		startedAt: new Date().toISOString(),
	};
	fs.writeFileSync(instanceFile, JSON.stringify(info, null, 2), { mode: 0o600 });
}

function removeInstance(): void {
	try {
		fs.unlinkSync(instanceFile);
	} catch {
		// already gone
	}
}

function refreshStatus(): void {
	if (!server?.port) {
		statusItem.text = '$(globe) Browser MCP: off';
		statusItem.tooltip = 'Browser MCP server is stopped';
		return;
	}
	const count = browserTools().length;
	statusItem.text = `$(globe) Browser MCP${count ? '' : ' (no pages shared)'}`;
	statusItem.tooltip = `127.0.0.1:${server.port} · ${count} browser tool(s) available`;
}

async function start(): Promise<void> {
	stop();
	const token = crypto.randomBytes(32).toString('hex');
	server = new BrowserMcpServer(token, version, cache, log);
	const port = await server.start();
	writeInstance(`http://127.0.0.1:${port}/mcp`, token);
	log.info(`listening on 127.0.0.1:${port}; instance file ${instanceFile}`);
	refreshStatus();
}

function stop(): void {
	server?.stop();
	server = undefined;
	removeInstance();
}

async function showStatus(): Promise<void> {
	refreshStatus();
	const tools = browserTools().map(t => t.name);
	const lines = [
		server?.port ? `Server: 127.0.0.1:${server.port}` : 'Server: stopped',
		`Instance file: ${instanceFile}`,
		`Browser tools visible now (${tools.length}): ${tools.join(', ') || 'none; share a page with the agent'}`,
	];
	log.info(lines.join('\n'));
	log.show(true);
}

export async function activate(context: vscode.ExtensionContext): Promise<void> {
	version = context.extension.packageJSON.version;
	cache = context.globalState;
	log = vscode.window.createOutputChannel('Browser MCP', { log: true });
	instanceFile = path.join(context.globalStorageUri.fsPath, 'instances', `${windowKey()}.json`);

	context.environmentVariableCollection.replace(INSTANCE_ENV, instanceFile);
	context.environmentVariableCollection.description = 'Lets Claude Code reach this window\'s integrated browser';

	statusItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
	statusItem.command = 'vscodeBrowserMcp.showStatus';
	statusItem.show();
	// lm.tools has no change event in the stable API; poll so the label tracks page sharing.
	const timer = setInterval(refreshStatus, 5000);

	context.subscriptions.push(
		log,
		statusItem,
		{ dispose: () => clearInterval(timer) },
		{ dispose: stop },
		vscode.commands.registerCommand('vscodeBrowserMcp.showStatus', showStatus),
		vscode.commands.registerCommand('vscodeBrowserMcp.restart', start),
		vscode.commands.registerCommand('vscodeBrowserMcp.stop', () => {
			stop();
			refreshStatus();
		}),
	);

	try {
		await start();
	} catch (err) {
		log.error('failed to start', err);
		refreshStatus();
	}
}

export function deactivate(): void {
	stop();
}
