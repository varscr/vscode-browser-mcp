import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { MODE_LABEL, type Mode } from './modes';
import { createPermissionsFile, PERMISSIONS_FILE, readPermissions } from './permissions';
import { BrowserMcpServer, browserTools, pagesShared } from './server';

// Terminals in this window get this variable so the Claude Code bridge finds this window's server.
const INSTANCE_ENV = 'VSCODE_BROWSER_MCP_INSTANCE';

let server: BrowserMcpServer | undefined;
let instanceFile: string;
let statusItem: vscode.StatusBarItem;
let log: vscode.LogOutputChannel;
let version: string;
let cache: vscode.Memento;
let mode: Mode = 'browse';
let shared = false;
let checking = false;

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
	statusItem.text = `$(globe) Browser MCP: ${MODE_LABEL[mode]}${shared ? '' : ' (no pages shared)'}`;
	statusItem.tooltip = 'What Claude may do in this window\'s browser. Click to change.';
}

function setMode(next: Mode): void {
	mode = next;
	log.info(`mode: ${MODE_LABEL[mode]}`);
	refreshStatus();
}

async function chooseMode(): Promise<void> {
	const pick = await vscode.window.showQuickPick([
		{ label: MODE_LABEL.browse, description: 'Look around, no changes.', mode: 'browse' as const },
		{ label: MODE_LABEL.edit, description: 'Also save, submit, delete and type anywhere.', mode: 'edit' as const },
	], { title: 'Browser MCP: what may Claude do in this window?', placeHolder: `Now: ${MODE_LABEL[mode]}. Details: ${PERMISSIONS_FILE}` });
	if (pick) {
		setMode(pick.mode);
	}
}

async function openPermissions(): Promise<void> {
	await vscode.window.showTextDocument(vscode.Uri.file(PERMISSIONS_FILE));
}

async function setModeOnShare(): Promise<void> {
	let defaultMode;
	try {
		({ defaultMode } = readPermissions());
	} catch (err) {
		// Every call is refused until the file is fixed.
		log.error('permissions file', err);
		const open = await vscode.window.showErrorMessage(
			`Browser MCP: ${PERMISSIONS_FILE} can't be used, so Claude is blocked. ${err instanceof Error ? err.message : err}`, 'Open File');
		if (open) {
			await openPermissions();
		}
		return;
	}
	if (defaultMode !== 'ask') {
		setMode(defaultMode);
		return;
	}
	// Modal so it waits for an answer; a toast hides after 10 s. Esc counts as Browse.
	const choice = await vscode.window.showInformationMessage(
		'Page shared with Claude. What may it do in this window?',
		{ modal: true, detail: 'Browse: look around, no changes.\nCan edit: also save, submit, delete and type anywhere.' },
		{ title: MODE_LABEL.edit, mode: 'edit' as const },
		{ title: MODE_LABEL.browse, mode: 'browse' as const, isCloseAffordance: true });
	// A late answer, after every page was unshared, must not unlock the next share.
	if (choice && shared) {
		setMode(choice.mode);
	}
}

// VS Code has no "page shared" event, so this is polled.
async function checkSharing(): Promise<void> {
	if (checking || !server?.port) {
		return;
	}
	checking = true;
	try {
		const now = await pagesShared();
		if (now === shared) {
			return;
		}
		shared = now;
		if (shared) {
			void setModeOnShare();
		} else {
			setMode('browse');
		}
	} catch (err) {
		log.warn('could not check shared pages', err);
	} finally {
		checking = false;
		refreshStatus();
	}
}

async function start(): Promise<void> {
	stop();
	const token = crypto.randomBytes(32).toString('hex');
	server = new BrowserMcpServer(token, version, cache, () => mode, log);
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
		`Mode: ${MODE_LABEL[mode]}; pages shared: ${shared ? 'yes' : 'no'}`,
		`Permissions file: ${PERMISSIONS_FILE}`,
		`Instance file: ${instanceFile}`,
		`Browser tools visible now (${tools.length}): ${tools.join(', ') || 'none; check workbench.browser.enableChatTools'}`,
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
	statusItem.command = 'vscodeBrowserMcp.chooseMode';
	statusItem.show();
	const timer = setInterval(() => void checkSharing(), 3000);

	context.subscriptions.push(
		log,
		statusItem,
		{ dispose: () => clearInterval(timer) },
		{ dispose: stop },
		vscode.commands.registerCommand('vscodeBrowserMcp.chooseMode', chooseMode),
		vscode.commands.registerCommand('vscodeBrowserMcp.openPermissions', openPermissions),
		vscode.commands.registerCommand('vscodeBrowserMcp.showStatus', showStatus),
		vscode.commands.registerCommand('vscodeBrowserMcp.restart', start),
		vscode.commands.registerCommand('vscodeBrowserMcp.stop', () => {
			stop();
			refreshStatus();
		}),
	);

	try {
		createPermissionsFile(path.join(context.extensionPath, 'permissions.json'));
		await start();
	} catch (err) {
		log.error('failed to start', err);
		refreshStatus();
	}
}

export function deactivate(): void {
	stop();
}
