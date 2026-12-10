import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { parsePermissions, type Permissions } from './modes';

// The single source of truth for what Claude may do, shared by every window.
export const PERMISSIONS_FILE = path.join(os.homedir(), '.vscode-browser-mcp.json');

// First run: copy the defaults shipped with the extension. An existing file is never touched.
export function createPermissionsFile(defaults: string, file = PERMISSIONS_FILE): void {
	if (!fs.existsSync(file)) {
		fs.writeFileSync(file, fs.readFileSync(defaults), { mode: 0o600, flag: 'wx' });
	}
}

// Read on every call, so edits apply at once. A missing or broken file throws: callers refuse, never guess.
export function readPermissions(file = PERMISSIONS_FILE): Permissions {
	return parsePermissions(fs.readFileSync(file, 'utf8'));
}
