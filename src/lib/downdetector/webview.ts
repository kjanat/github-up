import { CHROME_PATH_ENV } from '#github-up/lib/constants';
import { detectPossibleProblemsNote, pollPogoSnapshotFromEvaluate } from '#github-up/lib/downdetector/snapshot';
import type { Signal } from '#github-up/types';

type WebViewBackend =
	| 'chrome'
	| 'webkit'
	| {
		type: 'chrome';
		path?: string;
		url?: false;
		argv?: readonly string[];
	};

type WebViewOptions = {
	width?: number;
	height?: number;
	backend?: WebViewBackend;
};

type WebView = {
	navigate(url: string): Promise<void>;
	evaluate(expression: string): Promise<unknown>;
	close(): void;
};

type WebViewConstructor = new(options?: WebViewOptions) => WebView;

type BunGlobal = {
	WebView?: unknown;
};

type WebViewResult = Signal | { ok: false; error: string; retryWithCdp: true };

const WEBVIEW_WIDTH = 1920;
const WEBVIEW_HEIGHT = 1080;
const WEBVIEW_PHASE_TIMEOUT_MS = 20_000;
const CHROME_ARGV = [
	'--headless=new',
	'--disable-gpu',
	'--no-sandbox',
	'--disable-blink-features=AutomationControlled',
	'--window-size=1920,1080',
	'--user-agent=Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/147.0.0.0 Safari/537.36',
] as const;

function getBunGlobal(): BunGlobal | null {
	const value = (globalThis as typeof globalThis & { Bun?: BunGlobal }).Bun;
	return value === undefined ? null : value;
}

function getBunWebView(): WebViewConstructor | null {
	const WebView = getBunGlobal()?.WebView;
	return typeof WebView === 'function' ? (WebView as WebViewConstructor) : null;
}

function isBunRuntime(): boolean {
	return getBunGlobal() !== null;
}

/** Whether this runtime exposes `Bun.WebView`; callers without it should fall
 * back to the CDP path instead of failing outright. */
function hasBunWebView(): boolean {
	return getBunWebView() !== null;
}

function webViewOptions(chromePath?: string): WebViewOptions {
	const chromeOverride = chromePath ?? process.env[CHROME_PATH_ENV];
	if (chromeOverride) {
		return {
			width: WEBVIEW_WIDTH,
			height: WEBVIEW_HEIGHT,
			backend: {
				type: 'chrome',
				path: chromeOverride,
				url: false,
				argv: CHROME_ARGV,
			},
		};
	}

	if (process.platform !== 'darwin') {
		return {
			width: WEBVIEW_WIDTH,
			height: WEBVIEW_HEIGHT,
			backend: { type: 'chrome', url: false, argv: CHROME_ARGV },
		};
	}

	return { width: WEBVIEW_WIDTH, height: WEBVIEW_HEIGHT };
}

async function withTimeout<T>(operation: Promise<T>, timeoutMs: number): Promise<T> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		return await Promise.race([
			operation,
			new Promise<never>((_, reject) => {
				timer = setTimeout(() => reject(new Error('Bun.WebView timed out')), timeoutMs);
			}),
		]);
	} finally {
		clearTimeout(timer);
	}
}

async function checkWithWebView(
	WebView: WebViewConstructor,
	url: string,
	chromePath?: string,
	timeoutMs = WEBVIEW_PHASE_TIMEOUT_MS,
): Promise<WebViewResult> {
	let view: WebView;
	try {
		view = new WebView(webViewOptions(chromePath));
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		return { ok: false, error: message, retryWithCdp: true };
	}

	try {
		await withTimeout(view.navigate(url), timeoutMs);
		// Allow polling to finish normally, but bound a stuck evaluate() call.
		const result = await withTimeout(
			pollPogoSnapshotFromEvaluate((expression) => view.evaluate(expression).catch(() => null), timeoutMs),
			timeoutMs + 5_000,
		);

		if (result === null) {
			return { ok: false, error: 'CF challenge not cleared in time' };
		}
		if (result.kind === 'cloudflare-challenge') {
			return { ok: false, error: 'Cloudflare challenge page' };
		}

		if (result.pogo.outage === true) {
			return {
				ok: true,
				down: true,
				reason: result.heading ?? 'outage reported',
			};
		}

		const note = detectPossibleProblemsNote(result.heading);
		if (note !== undefined) {
			return { ok: true, down: false, note };
		}

		return { ok: true, down: false };
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		return { ok: false, error: message, retryWithCdp: true };
	} finally {
		view.close();
	}
}

async function checkDownDetectorWithWebView(
	url: string,
	chromePath?: string,
): Promise<WebViewResult> {
	const WebView = getBunWebView();
	if (WebView === null) {
		return {
			ok: false,
			error: 'Bun.WebView is unavailable; upgrade Bun or run with Node',
			retryWithCdp: true,
		};
	}

	// Bun's Chrome backend requires the main thread. A caller already in a
	// worker gets the normal startup failure and can fall back to Chrome/CDP.
	return checkWithWebView(WebView, url, chromePath);
}

export { checkDownDetectorWithWebView, checkWithWebView, hasBunWebView, isBunRuntime };
export type { WebView, WebViewConstructor, WebViewResult };
