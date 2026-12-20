import { DOWNDETECTOR_URL } from '#github-up/lib/constants';
import { openCdpTarget } from '#github-up/lib/downdetector/cdp';
import { launchBrowser } from '#github-up/lib/downdetector/chrome';
import { afterEach, describe, expect, test } from 'bun:test';

const originalFetch = globalThis.fetch;
const originalWebSocket = globalThis.WebSocket;

type SentMessage = {
	id: number;
	method: string;
	params?: Record<string, unknown>;
};

function stubTargetResponse(): void {
	globalThis.fetch = Object.assign(
		async () => Response.json({ webSocketDebuggerUrl: 'ws://127.0.0.1/devtools/page/1' }),
		{ preconnect: originalFetch.preconnect },
	);
}

afterEach(() => {
	globalThis.fetch = originalFetch;
	globalThis.WebSocket = originalWebSocket;
});

describe(launchBrowser.name, () => {
	test('surfaces a spawn failure instead of a generic CDP timeout', async () => {
		const result = await launchBrowser('/no/such/chrome-binary');

		expect(result.ok).toBe(false);
		if (result.ok) throw new Error('expected launch to fail');
		expect(result.error).toContain('Chrome launch failed');
		expect(result.error).toContain('ENOENT');
	});
});

describe(openCdpTarget.name, () => {
	test('aborts a stalled target request', async () => {
		const controller = new AbortController();
		const cause = new Error('CDP budget expired');
		const requested = Promise.withResolvers<void>();
		const release = Promise.withResolvers<Response>();
		const server = Bun.serve({
			port: 0,
			hostname: '127.0.0.1',
			fetch: () => {
				requested.resolve();
				return release.promise;
			},
		});

		try {
			const pending = openCdpTarget(server.url.origin, DOWNDETECTOR_URL, controller.signal);
			await requested.promise;
			controller.abort(cause);
			await expect(pending).rejects.toBe(cause);
		} finally {
			release.resolve(new Response());
			server.stop(true);
		}
	});

	test('closes a WebSocket that has not opened when the budget expires', async () => {
		let closed = false;
		class UnopenedWebSocket {
			close(): void {
				closed = true;
			}
		}

		stubTargetResponse();
		globalThis.WebSocket = UnopenedWebSocket as unknown as typeof WebSocket;

		await expect(openCdpTarget(
			'http://127.0.0.1:9222',
			DOWNDETECTOR_URL,
			AbortSignal.timeout(20),
		)).rejects.toMatchObject({ name: 'TimeoutError' });
		expect(closed).toBe(true);
	});

	test('cancels a pending navigation command and closes its socket', async () => {
		let closed = false;
		const controller = new AbortController();
		const cause = new Error('CDP budget expired');
		class StalledWebSocket {
			onopen: (() => void) | null = null;
			onmessage: ((event: { data: string }) => void) | null = null;

			constructor() {
				queueMicrotask(() => this.onopen?.());
			}

			send(data: string): void {
				const command = JSON.parse(data) as SentMessage;
				queueMicrotask(() => {
					if (command.method === 'Page.navigate') controller.abort(cause);
					else this.onmessage?.({ data: JSON.stringify({ id: command.id }) });
				});
			}

			close(): void {
				closed = true;
			}
		}

		stubTargetResponse();
		globalThis.WebSocket = StalledWebSocket as unknown as typeof WebSocket;
		await expect(openCdpTarget(
			'http://127.0.0.1:9222',
			DOWNDETECTOR_URL,
			controller.signal,
		)).rejects.toBe(cause);
		expect(closed).toBe(true);
	});

	test('creates a blank target and navigates after attaching', async () => {
		const requests: { method: string; url: string }[] = [];
		const sentMessages: SentMessage[] = [];

		class FakeWebSocket {
			onopen: (() => void) | null = null;
			onmessage: ((event: { data: string }) => void) | null = null;

			constructor(readonly url: string) {
				setTimeout(() => this.onopen?.(), 0);
			}

			send(data: string): void {
				const message = JSON.parse(data) as SentMessage;
				sentMessages.push(message);

				setTimeout(() => {
					this.onmessage?.({
						data: JSON.stringify({ id: message.id, result: {} }),
					});
				}, 0);
			}

			close(): void {}
		}

		globalThis.fetch = (async (input, init) => {
			requests.push({
				method: init?.method ?? 'GET',
				url: String(input),
			});

			return new Response(
				JSON.stringify({
					webSocketDebuggerUrl: 'ws://127.0.0.1/devtools/page/1',
				}),
			);
		}) as typeof fetch;
		globalThis.WebSocket = FakeWebSocket as unknown as typeof WebSocket;

		const target = await openCdpTarget(
			'http://127.0.0.1:9222',
			DOWNDETECTOR_URL,
			AbortSignal.timeout(1000),
		);

		expect(target.ok).toBe(true);
		if (!target.ok) throw new Error(target.error);

		expect(requests).toEqual([
			{
				method: 'PUT',
				url: `http://127.0.0.1:9222/json/new?${
					encodeURIComponent(
						'about:blank',
					)
				}`,
			},
		]);
		expect(
			sentMessages.map(({ method, params }) => ({ method, params })),
		).toEqual([
			{ method: 'Page.enable', params: {} },
			{
				method: 'Page.navigate',
				params: { url: DOWNDETECTOR_URL },
			},
		]);

		target.close();
	});
});
