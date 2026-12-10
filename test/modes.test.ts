import { describe, expect, test } from 'bun:test';
import { browseRefusal, hasSharedPages } from '../extension/src/modes';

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

describe('hasSharedPages', () => {
	test('reads VS Code\'s page list', () => {
		expect(hasSharedPages('The following browser pages are currently shared with you and can be interacted with using the browser tools:\n- x')).toBe(true);
		expect(hasSharedPages('No browser pages are currently shared with you.\n\n4 pages are open but not shared.')).toBe(false);
		expect(hasSharedPages('No browser pages are currently open.')).toBe(false);
	});
});
