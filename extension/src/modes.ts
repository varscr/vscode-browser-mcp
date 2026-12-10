// Applies the permissions file. No vscode import on purpose so the rules are unit-testable.

export type Mode = 'browse' | 'edit';

export const MODE_LABEL: Record<Mode, string> = { browse: 'Browse', edit: 'Can edit' };

export interface ModeRules {
	tools: string[];
	// Left out = no limit.
	typeOnlyIn?: string[];
	blockedClicks?: string[];
}

export interface Permissions {
	defaultMode: 'ask' | Mode;
	browse: ModeRules;
	edit: ModeRules;
}

function checkKeys(value: unknown, where: string, allowed: string[]): Record<string, unknown> {
	if (typeof value !== 'object' || value === null || Array.isArray(value)) {
		throw new Error(`${where} must be an object`);
	}
	// A misspelled limit must not silently disappear.
	const unknown = Object.keys(value).find(k => !allowed.includes(k));
	if (unknown) {
		throw new Error(`${where} has an unknown key "${unknown}"`);
	}
	return value as Record<string, unknown>;
}

function wordList(value: unknown, where: string): string[] {
	if (!Array.isArray(value) || !value.every(v => typeof v === 'string' && v.trim())) {
		throw new Error(`${where} must be a list of words`);
	}
	return value;
}

function parseRules(value: unknown, where: string): ModeRules {
	const rules = checkKeys(value, where, ['tools', 'typeOnlyIn', 'blockedClicks']);
	return {
		tools: wordList(rules.tools, `${where}.tools`),
		typeOnlyIn: rules.typeOnlyIn === undefined ? undefined : wordList(rules.typeOnlyIn, `${where}.typeOnlyIn`),
		blockedClicks: rules.blockedClicks === undefined ? undefined : wordList(rules.blockedClicks, `${where}.blockedClicks`),
	};
}

// Throws with a readable reason when the file is not valid.
export function parsePermissions(text: string): Permissions {
	const file = checkKeys(JSON.parse(text), 'the file', ['defaultMode', 'browse', 'edit']);
	const { defaultMode } = file;
	if (defaultMode !== 'ask' && defaultMode !== 'browse' && defaultMode !== 'edit') {
		throw new Error('defaultMode must be "ask", "browse" or "edit"');
	}
	return { defaultMode, browse: parseRules(file.browse, 'browse'), edit: parseRules(file.edit, 'edit') };
}

function findWord(list: string[], text: string): string | undefined {
	const escaped = list.map(w => w.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
	return escaped.length ? new RegExp(`\\b(${escaped.join('|')})\\b`, 'i').exec(text)?.[0] : undefined;
}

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

// Why these rules refuse this call, or undefined when it is allowed. Clicks and typing are judged by
// the description the agent wrote, so this is a guardrail, not a guarantee.
export function refusal(rules: ModeRules, tool: string, input: Record<string, unknown>): string | undefined {
	if (!rules.tools.includes(tool)) {
		return `${tool} is not allowed`;
	}
	const target = words(input.element, input.selector);
	const blocked = findWord(rules.blockedClicks ?? [], target);
	switch (tool) {
		case 'open_browser_page':
		case 'navigate_page': {
			// A javascript: URL runs code in the page, so it needs the same permission as Playwright.
			if (rules.tools.includes('run_playwright_code')) {
				return undefined;
			}
			// Opening without a url only helps the user share a page; back/forward/reload have no url.
			const noUrl = tool === 'open_browser_page' ? input.url === undefined : (input.type ?? 'url') !== 'url';
			return noUrl || isWebUrl(input.url) ? undefined : 'only http(s) URLs can be opened';
		}
		case 'click_element':
			if (rules.blockedClicks && !words(input.element).trim()) {
				return 'the click has no description';
			}
			return blocked ? `"${blocked}" is a blocked click` : undefined;
		case 'type_in_page':
			if (!rules.typeOnlyIn) {
				return undefined;
			}
			return findWord(rules.typeOnlyIn, words(input.element)) && !blocked
				? undefined : `typing is only allowed in: ${rules.typeOnlyIn.join(', ')}`;
		default:
			return undefined;
	}
}

// list_browser_pages has no structured output; this is the sentence VS Code starts the page list with.
export function hasSharedPages(listOutput: string): boolean {
	return /browser pages are currently shared with you and/i.test(listOutput);
}
