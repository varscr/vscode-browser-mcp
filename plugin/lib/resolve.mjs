// Finds the VS Code window whose Browser MCP server this bridge should talk to.
import { readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve, sep } from 'node:path';

export const EXTENSION_ID = 'varscr.vscode-browser-mcp';

export function instanceDirs(home = homedir()) {
	const roots = [
		join(home, '.config', 'Code'),
		join(home, '.config', 'Code - Insiders'),
		join(home, '.vscode-server', 'data'),
		join(home, 'Library', 'Application Support', 'Code'),
	];
	return roots.map(r => join(r, 'User', 'globalStorage', EXTENSION_ID, 'instances'));
}

export function readJson(file) {
	try {
		return JSON.parse(readFileSync(file, 'utf8'));
	} catch {
		return undefined;
	}
}

export function isPidAlive(pid) {
	try {
		process.kill(pid, 0);
		return true;
	} catch (err) {
		return err.code === 'EPERM';
	}
}

function usable(info, alive) {
	return !!info?.url && !!info.token && (!info.pid || alive(info.pid));
}

// Pure choice so it can be tested: the window owning cwd (deepest folder wins, newest on a tie),
// else the newest live window.
export function pickInstance(instances, cwd, alive = isPidAlive) {
	const live = instances.filter(i => usable(i, alive));
	const dir = resolve(cwd);
	let best;
	let bestLen = -1;
	for (const inst of live) {
		for (const folder of inst.workspaceFolders ?? []) {
			const f = resolve(folder);
			if (dir !== f && !dir.startsWith(f + sep)) {
				continue;
			}
			if (f.length > bestLen || (f.length === bestLen && (inst.startedAt ?? '') > (best.startedAt ?? ''))) {
				best = inst;
				bestLen = f.length;
			}
		}
	}
	return best ?? live.sort((a, b) => (b.startedAt ?? '').localeCompare(a.startedAt ?? ''))[0];
}

// The terminal env var names this window's file exactly; otherwise scan every window's file.
export function resolveEndpoint({ env = process.env, cwd = process.cwd(), dirs = instanceDirs(), alive = isPidAlive } = {}) {
	const pinned = env.VSCODE_BROWSER_MCP_INSTANCE;
	if (pinned) {
		const info = readJson(pinned);
		if (usable(info, alive)) {
			return { url: info.url, token: info.token };
		}
	}
	const instances = dirs.flatMap(dir => {
		try {
			return readdirSync(dir).filter(f => f.endsWith('.json')).map(f => readJson(join(dir, f)));
		} catch {
			return [];
		}
	});
	const best = pickInstance(instances, cwd, alive);
	return best ? { url: best.url, token: best.token } : undefined;
}
