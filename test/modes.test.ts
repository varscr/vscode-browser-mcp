import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { hasSharedPages, parsePermissions, refusal } from '../extension/src/modes';
import { createPermissionsFile, readPermissions } from '../extension/src/permissions';

const DEFAULTS = join(import.meta.dir, '../extension/permissions.json');
const shipped = readPermissions(DEFAULTS);
const browseRefusal = (tool: string, input: Record<string, unknown>) => refusal(shipped.browse, tool, input);

const click = (element: string, selector?: string) => browseRefusal('click_element', { pageId: '1', element, selector });
const type = (element?: string, extra = {}) => browseRefusal('type_in_page', { pageId: '1', element, text: 'x', ...extra });

describe('browse mode', () => {
	test('allows looking around', () => {
		for (const tool of ['list_browser_pages', 'read_page', 'screenshot_page', 'hover_element']) {
			expect(browseRefusal(tool, {})).toBeUndefined();
		}
		for (const el of ['Settings tab', 'Applications link', 'user menu', 'Next page arrow', 'Updates tab', 'Address column header']) {
			expect(click(el)).toBeUndefined();
		}
	});

	test('refuses clicks that change something', () => {
		for (const el of ['Save Changes button', 'DELETE', 'Create application', 'submit button', 'MFA toggle', 'Send invite', '']) {
			expect(click(el)).toBeString();
		}
	});

	test('the selector counts too, including camelCase and snake_case', () => {
		expect(click('blue button', '#saveBtn')).toBeString();
		expect(click('blue button', '.delete_user')).toBeString();
		expect(click('blue button', 'button[type=submit]')).toBeString();
	});

	test('types only in search and filter boxes', () => {
		expect(type('search box')).toBeUndefined();
		expect(type('Filter users field', { submit: true })).toBeUndefined();
		expect(type('Name field')).toBeString();
		expect(type('name of the search to save')).toBeString();
		expect(type(undefined)).toBeString();
		expect(type('Name field', { selector: '#search' })).toBeString();
	});

	test('navigates to web URLs and through history, never javascript:', () => {
		expect(browseRefusal('navigate_page', { url: 'https://example.com' })).toBeUndefined();
		expect(browseRefusal('navigate_page', { type: 'back' })).toBeUndefined();
		expect(browseRefusal('open_browser_page', { url: 'http://localhost:3000' })).toBeUndefined();
		expect(browseRefusal('open_browser_page', {})).toBeUndefined();
		expect(browseRefusal('navigate_page', { url: 'javascript:alert(1)' })).toBeString();
		expect(browseRefusal('navigate_page', { url: ' java\nscript:alert(1)' })).toBeString();
		expect(browseRefusal('navigate_page', {})).toBeString();
	});

	test('refuses everything else, including unknown tools', () => {
		for (const tool of ['drag_element', 'handle_dialog', 'run_playwright_code', 'some_new_tool']) {
			expect(browseRefusal(tool, {})).toBeString();
		}
	});
});

describe('can edit mode', () => {
	test('allows every tool as shipped', () => {
		for (const tool of ['drag_element', 'handle_dialog', 'run_playwright_code', 'click_element', 'type_in_page']) {
			expect(refusal(shipped.edit, tool, {})).toBeUndefined();
		}
		expect(refusal(shipped.edit, 'click_element', { element: 'Delete button' })).toBeUndefined();
	});

	test('without Playwright, javascript: URLs are refused too', () => {
		const rules = { tools: ['navigate_page'] };
		expect(refusal(rules, 'run_playwright_code', {})).toBeString();
		expect(refusal(rules, 'navigate_page', { url: 'javascript:alert(1)' })).toBeString();
		expect(refusal(rules, 'navigate_page', { url: 'https://example.com' })).toBeUndefined();
	});
});

describe('permissions file', () => {
	const edited = (change: object) => JSON.stringify({ ...JSON.parse(readFileSync(DEFAULTS, 'utf8')), ...change });

	test('edits decide what is allowed', () => {
		const p = parsePermissions(edited({ defaultMode: 'edit', browse: { tools: ['click_element'], blockedClicks: ['next (step)'] } }));
		expect(p.defaultMode).toBe('edit');
		expect(refusal(p.browse, 'read_page', {})).toBeString();
		expect(refusal(p.browse, 'click_element', { element: 'Save button' })).toBeUndefined();
	});

	test('rejects mistakes instead of ignoring them', () => {
		expect(() => parsePermissions('{')).toThrow();
		expect(() => parsePermissions(edited({ defaultMode: 'Edit' }))).toThrow('defaultMode');
		expect(() => parsePermissions(edited({ edit: undefined }))).toThrow('edit');
		expect(() => parsePermissions(edited({ browse: { tools: [], blockedClick: ['save'] } }))).toThrow('blockedClick');
		expect(() => parsePermissions(edited({ browse: { tools: [], blockedClicks: [''] } }))).toThrow('blockedClicks');
	});

	test('is created once and never overwritten', () => {
		const file = join(mkdtempSync(join(tmpdir(), 'permissions-')), 'p.json');
		createPermissionsFile(DEFAULTS, file);
		expect(readPermissions(file)).toEqual(shipped);
		writeFileSync(file, edited({ defaultMode: 'browse' }));
		createPermissionsFile(DEFAULTS, file);
		expect(readPermissions(file).defaultMode).toBe('browse');
	});
});

describe('hasSharedPages', () => {
	test('reads VS Code\'s page list', () => {
		expect(hasSharedPages('The following browser pages are currently shared with you and can be interacted with using the browser tools:\n- x')).toBe(true);
		expect(hasSharedPages('No browser pages are currently shared with you.\n\n4 pages are open but not shared.')).toBe(false);
		expect(hasSharedPages('No browser pages are currently open.')).toBe(false);
	});
});
