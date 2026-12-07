import { afterAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pickInstance, resolveEndpoint } from '../plugin/lib/resolve.mjs';

const alive = (pid: number) => pid !== 999;
const inst = (over: Record<string, unknown>) => ({ url: 'http://127.0.0.1:1/mcp', token: 't', pid: 1, startedAt: '2026-10-01', workspaceFolders: [], ...over });

describe('pickInstance', () => {
	test('picks the window that owns cwd, deepest folder wins', () => {
		const a = inst({ url: 'a', workspaceFolders: ['/home/f/Documents'] });
		const b = inst({ url: 'b', workspaceFolders: ['/home/f/Documents/apps'] });
		expect(pickInstance([a, b], '/home/f/Documents/apps/x', alive)?.url).toBe('b');
	});

	test('does not match a sibling folder with the same prefix', () => {
		const a = inst({ url: 'a', workspaceFolders: ['/home/f/app'], startedAt: '2026-01-01' });
		const b = inst({ url: 'b', workspaceFolders: ['/elsewhere'], startedAt: '2026-09-01' });
		expect(pickInstance([a, b], '/home/f/application', alive)?.url).toBe('b');
	});

	test('tie on folder goes to the newest window', () => {
		const a = inst({ url: 'a', workspaceFolders: ['/w'], startedAt: '2026-01-01' });
		const b = inst({ url: 'b', workspaceFolders: ['/w'], startedAt: '2026-02-01' });
		expect(pickInstance([a, b], '/w', alive)?.url).toBe('b');
	});

	test('skips dead pids and entries without a token', () => {
		const dead = inst({ url: 'dead', pid: 999, workspaceFolders: ['/w'] });
		const noToken = inst({ url: 'nt', token: undefined, workspaceFolders: ['/w'] });
		const other = inst({ url: 'ok', workspaceFolders: ['/x'] });
		expect(pickInstance([dead, noToken, other], '/w', alive)?.url).toBe('ok');
	});

	test('nothing live returns undefined', () => {
		expect(pickInstance([inst({ pid: 999 }), undefined], '/w', alive)).toBeUndefined();
	});
});

describe('resolveEndpoint', () => {
	const root = mkdtempSync(join(tmpdir(), 'vbm-'));
	const dir = join(root, 'instances');
	mkdirSync(dir);
	afterAll(() => rmSync(root, { recursive: true, force: true }));

	test('env var file wins over scanning', () => {
		const pinned = join(root, 'pinned.json');
		writeFileSync(pinned, JSON.stringify(inst({ url: 'pinned', workspaceFolders: [] })));
		writeFileSync(join(dir, 'w.json'), JSON.stringify(inst({ url: 'scanned', workspaceFolders: ['/w'] })));
		expect(resolveEndpoint({ env: { VSCODE_BROWSER_MCP_INSTANCE: pinned }, cwd: '/w', dirs: [dir], alive })).toEqual({ url: 'pinned', token: 't' });
	});

	test('dead env-var window falls back to scanning', () => {
		const pinned = join(root, 'dead.json');
		writeFileSync(pinned, JSON.stringify(inst({ url: 'gone', pid: 999 })));
		expect(resolveEndpoint({ env: { VSCODE_BROWSER_MCP_INSTANCE: pinned }, cwd: '/w', dirs: [dir], alive })?.url).toBe('scanned');
	});

	test('missing dirs and broken files resolve to undefined', () => {
		writeFileSync(join(root, 'broken.json'), '{nope');
		expect(resolveEndpoint({ env: {}, cwd: '/w', dirs: [join(root, 'missing')], alive })).toBeUndefined();
	});
});
