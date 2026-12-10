// What Claude may do in this window. No vscode import on purpose so the rules are unit-testable.

export type Mode = 'browse' | 'edit';

export const MODE_LABEL: Record<Mode, string> = { browse: 'Browse', edit: 'Can edit' };

const ALWAYS_ALLOWED = new Set(['list_browser_pages', 'read_page', 'screenshot_page', 'hover_element']);

const CHANGE_WORDS = new RegExp(
	'\\b(' + [
		'save', 'submit', 'update', 'apply', 'confirm', 'create', 'add', 'insert', 'upload', 'import', 'duplicate',
		'delete', 'remove', 'discard', 'clear', 'reset', 'restore', 'archive', 'rename', 'replace',
		'send', 'reply', 'publish', 'unpublish', 'share', 'invite', 'approve', 'accept', 'reject', 'decline',
		'enable', 'disable', 'activate', 'deactivate', 'toggle', 'switch', 'checkbox', 'radio',
		'revoke', 'rotate', 'regenerate', 'generate', 'connect', 'disconnect', 'authorize', 'grant',
		'run', 'start', 'stop', 'restart', 'deploy', 'merge', 'install', 'uninstall', 'cancel',
		'pay', 'buy', 'purchase', 'checkout', 'subscribe', 'unsubscribe', 'upgrade', 'downgrade',
		'logout', 'log out', 'sign out',
	].join('|') + ')\\b', 'i');

const SEARCH_WORDS = /\b(search|filter)\b/i;

// "#saveBtn" and "delete_user" should match like "save btn" and "delete user".
function words(...parts: unknown[]): string {
	return parts.filter(p => typeof p === 'string').join(' ')
		.replace(/([a-z0-9])([A-Z])/g, '$1 $2')
		.replace(/_/g, ' ');
}

function isWebUrl(url: unknown): boolean {
	try {
		return ['http:', 'https:'].includes(new URL(String(url)).protocol);
	} catch {
		return false;
	}
}

// Why Browse mode refuses this call, or undefined when it is allowed. Clicks and typing are judged by
// the description the agent wrote, so this is a guardrail, not a guarantee. Unknown tools are refused.
export function browseRefusal(tool: string, input: Record<string, unknown>): string | undefined {
	if (ALWAYS_ALLOWED.has(tool)) {
		return undefined;
	}
	const target = words(input.element, input.selector);
	switch (tool) {
		case 'open_browser_page':
			// Without a url the tool only helps the user share a page.
			return input.url === undefined || isWebUrl(input.url) ? undefined : 'only http(s) URLs can be opened';
		case 'navigate_page':
			// A javascript: URL would run code in the page.
			return (input.type ?? 'url') !== 'url' || isWebUrl(input.url) ? undefined : 'only http(s) URLs can be opened';
		case 'click_element': {
			if (!words(input.element).trim()) {
				return 'the click has no description';
			}
			const word = CHANGE_WORDS.exec(target)?.[0];
			return word ? `"${word}" looks like it changes something` : undefined;
		}
		case 'type_in_page':
			return SEARCH_WORDS.test(words(input.element)) && !CHANGE_WORDS.test(target)
				? undefined : 'typing is only allowed in search or filter boxes';
		default:
			return `${tool} is not allowed`;
	}
}

// list_browser_pages has no structured output; this is the sentence VS Code starts the page list with.
export function hasSharedPages(listOutput: string): boolean {
	return /browser pages are currently shared with you and/i.test(listOutput);
}
