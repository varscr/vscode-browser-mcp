import { describe, expect, test } from 'bun:test';
import { toMcpContent } from '../extension/src/content';

describe('toMcpContent', () => {
	test('text parts become text blocks', () => {
		expect(toMcpContent([{ value: 'hello' }])).toEqual([{ type: 'text', text: 'hello' }]);
	});

	test('image data parts become base64 image blocks', () => {
		const data = new Uint8Array([137, 80, 78, 71]);
		expect(toMcpContent([{ mimeType: 'image/png', data }])).toEqual([
			{ type: 'image', data: Buffer.from(data).toString('base64'), mimeType: 'image/png' },
		]);
	});

	test('non-image data parts are decoded as text', () => {
		const data = new TextEncoder().encode('{"a":1}');
		expect(toMcpContent([{ mimeType: 'application/json', data }])).toEqual([{ type: 'text', text: '{"a":1}' }]);
	});

	test('unknown parts are kept as JSON, null/undefined dropped', () => {
		expect(toMcpContent([{ node: 'tsx' }, null, undefined])).toEqual([{ type: 'text', text: '{"node":"tsx"}' }]);
	});

	test('an empty result still returns one block', () => {
		expect(toMcpContent([])).toEqual([{ type: 'text', text: '(the tool returned no content)' }]);
	});

	test('mixed parts keep their order', () => {
		const out = toMcpContent([{ value: 'a' }, { mimeType: 'image/jpeg', data: new Uint8Array([1]) }, { value: 'b' }]);
		expect(out.map(c => c.type)).toEqual(['text', 'image', 'text']);
	});
});
