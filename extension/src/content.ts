// Converts a vscode.LanguageModelToolResult's parts into MCP content blocks.
// Duck-typed on purpose so it runs without the vscode module (unit tests).

export type McpContent =
	| { type: 'text'; text: string }
	| { type: 'image'; data: string; mimeType: string };

type TextPart = { value: string };
type DataPart = { mimeType: string; data: Uint8Array };

function isTextPart(part: unknown): part is TextPart {
	return typeof (part as TextPart)?.value === 'string';
}

function isDataPart(part: unknown): part is DataPart {
	const p = part as DataPart;
	return typeof p?.mimeType === 'string' && p.data instanceof Uint8Array;
}

export function toMcpContent(parts: readonly unknown[]): McpContent[] {
	const out: McpContent[] = [];
	for (const part of parts) {
		if (isTextPart(part)) {
			out.push({ type: 'text', text: part.value });
		} else if (isDataPart(part)) {
			if (part.mimeType.startsWith('image/')) {
				out.push({ type: 'image', data: Buffer.from(part.data).toString('base64'), mimeType: part.mimeType });
			} else {
				out.push({ type: 'text', text: new TextDecoder().decode(part.data) });
			}
		} else if (part !== undefined && part !== null) {
			// Prompt-tsx parts and unknown shapes: keep something readable rather than dropping them.
			out.push({ type: 'text', text: JSON.stringify(part) });
		}
	}
	return out.length ? out : [{ type: 'text', text: '(the tool returned no content)' }];
}
