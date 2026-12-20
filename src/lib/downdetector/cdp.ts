/**
 * This module provides a simple interface for connecting to a Chrome DevTools Protocol (CDP) target.
 * It allows you to open a new CDP target for a given URL and send commands to it.
 */

/** A function type for sending CDP commands and receiving responses. */
type CdpSend = (
	/** The CDP method to call, e.g. `'Page.navigate'` or `'Runtime.evaluate'`. */
	method: string,
	/** Optional parameters for the CDP method. */
	params?: Record<string, unknown>,
) => Promise<unknown>;

/** Information about a CDP target, including the WebSocket URL for debugging. */
type TargetInfo = {
	/** The WebSocket URL to connect to the CDP target. */
	webSocketDebuggerUrl: string;
};

/** Type guard to check if a value is a {@linkcode TargetInfo} object. */
function isTargetInfo(value: unknown): value is TargetInfo {
	return (
		value !== null
		&& typeof value === 'object'
		&& 'webSocketDebuggerUrl' in value
		&& typeof value.webSocketDebuggerUrl === 'string'
	);
}

/** Type guard to check if a value is a CDP message with an 'id' property. */
function isCdpMessage(value: unknown): value is { id: number } {
	return (
		value !== null
		&& typeof value === 'object'
		&& 'id' in value
		&& typeof value.id === 'number'
	);
}

/** Creates a CDP connection by wrapping a WebSocket and providing a send function for CDP commands. */
function createCdpConnection(ws: WebSocket, signal: AbortSignal): CdpSend {
	const pending = new Map<number, (message: unknown) => void>();
	let messageId = 0;

	ws.onmessage = (event) => {
		const text = typeof event.data === 'string'
			? event.data
			: event.data instanceof ArrayBuffer
			? new TextDecoder().decode(event.data)
			: null;
		if (text === null) return;

		let parsed: unknown;
		try {
			parsed = JSON.parse(text);
		} catch {
			return;
		}

		if (!isCdpMessage(parsed)) return;

		const callback = pending.get(parsed.id);
		if (typeof callback !== 'function') return;

		pending.delete(parsed.id);
		callback(parsed);
	};

	return (method, params = {}) =>
		new Promise((resolve, reject) => {
			signal.throwIfAborted();
			const id = ++messageId;
			const cleanup = () => {
				clearTimeout(timer);
				pending.delete(id);
				signal.removeEventListener('abort', onAbort);
			};
			const onAbort = () => {
				cleanup();
				reject(signal.reason);
			};
			const timer = setTimeout(() => {
				cleanup();
				reject(new Error(`CDP command '${method}' timed out`));
			}, 5000);

			signal.addEventListener('abort', onAbort, { once: true });
			pending.set(id, (message) => {
				cleanup();
				resolve(message);
			});

			try {
				ws.send(JSON.stringify({ id, method, params }));
			} catch (error) {
				cleanup();
				reject(error);
			}
		});
}

/** Opens a new CDP target for the specified URL and returns an interface for sending CDP commands.
 *
 * @param base - The base URL of the CDP endpoint, e.g. `'http://localhost:9222'`.
 * @param url - The URL to navigate the new CDP target to.
 * @param signal - The deadline for attaching and sending commands.
 * @returns A promise that resolves to an object containing a send function for
 * CDP commands and a close function, or an error message if the target could
 * not be opened.
 */
async function openCdpTarget(
	base: string,
	url: string,
	signal: AbortSignal,
): Promise<
	{ ok: true; send: CdpSend; close: () => void } | { ok: false; error: string }
> {
	const targetResponse = await fetch(
		`${base}/json/new?${encodeURIComponent('about:blank')}`,
		{ method: 'PUT', signal },
	);
	const targetJson: unknown = await targetResponse.json();
	if (!isTargetInfo(targetJson)) {
		return { ok: false, error: 'unexpected CDP target shape' };
	}

	signal.throwIfAborted();
	const ws = new WebSocket(targetJson.webSocketDebuggerUrl);
	try {
		const { promise, resolve, reject } = Promise.withResolvers<void>();
		const onAbort = () => reject(signal.reason);
		signal.addEventListener('abort', onAbort, { once: true });
		ws.onopen = () => resolve();
		ws.onerror = () => reject(new Error('WebSocket connection failed'));
		ws.onclose = () => reject(new Error('WebSocket closed before opening'));

		try {
			await promise;
		} finally {
			signal.removeEventListener('abort', onAbort);
		}

		const send = createCdpConnection(ws, signal);
		await send('Page.enable');
		await send('Page.navigate', { url });
		return { ok: true, send, close: () => ws.close() };
	} catch (error) {
		ws.close();
		throw error;
	}
}

export { openCdpTarget };
export type { CdpSend };
