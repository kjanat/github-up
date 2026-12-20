import { checkWithBrowser } from '#github-up/lib/downdetector';
import { findChrome } from '#github-up/lib/downdetector/chrome';
import { checkDownDetectorWithWebView, checkWithWebView } from '#github-up/lib/downdetector/webview';
import { describe, expect, test } from 'bun:test';

const chromeArgv = [
	'--headless=new',
	'--disable-gpu',
	'--no-sandbox',
	'--disable-blink-features=AutomationControlled',
	'--window-size=1920,1080',
	'--user-agent=Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/147.0.0.0 Safari/537.36',
] as const;

function expectedOptions(path?: string) {
	if (process.platform === 'darwin' && path === undefined) {
		return { width: 1920, height: 1080 };
	}

	return {
		width: 1920,
		height: 1080,
		backend: {
			type: 'chrome',
			url: false,
			argv: chromeArgv,
			...(path === undefined ? {} : { path }),
		},
	};
}

describe(checkWithWebView.name, () => {
	test('navigates with Bun WebView and maps a non-outage snapshot', async () => {
		let constructedOptions: unknown;
		let navigatedUrl = '';
		let evaluatedExpression = '';
		let closed = false;

		class FakeWebView {
			constructor(options?: unknown) {
				constructedOptions = options;
			}

			async navigate(url: string): Promise<void> {
				navigatedUrl = url;
			}

			async evaluate(expression: string): Promise<unknown> {
				evaluatedExpression = expression;
				return {
					title: 'GitHub status',
					pogo: { outage: false },
					h1: 'GitHub',
				};
			}

			close(): void {
				closed = true;
			}
		}

		const result = await checkWithWebView(
			FakeWebView,
			'https://downdetector.com/status/github/',
		);

		expect(result).toEqual({ ok: true, down: false });
		expect(constructedOptions).toEqual(expectedOptions());
		expect(navigatedUrl).toBe('https://downdetector.com/status/github/');
		expect(evaluatedExpression).toContain('window.PogoConfig');
		expect(closed).toBe(true);
	});

	test('uses an explicit Chrome path through WebView backend options', async () => {
		let constructedOptions: unknown;

		class FakeWebView {
			constructor(options?: unknown) {
				constructedOptions = options;
			}

			async navigate(): Promise<void> {}

			async evaluate(): Promise<unknown> {
				return {
					title: 'GitHub status',
					pogo: { outage: true },
					h1: 'User reports indicate problems at GitHub',
				};
			}

			close(): void {}
		}

		const result = await checkWithWebView(
			FakeWebView,
			'https://downdetector.com/status/github/',
			'/usr/bin/chromium',
		);

		expect(result).toEqual({
			ok: true,
			down: true,
			reason: 'User reports indicate problems at GitHub',
		});
		expect(constructedOptions).toEqual(expectedOptions('/usr/bin/chromium'));
	});

	test('reports Cloudflare challenge pages without waiting for timeout', async () => {
		let evaluateCount = 0;
		let closed = false;

		class FakeWebView {
			async navigate(): Promise<void> {}

			async evaluate(): Promise<unknown> {
				evaluateCount += 1;
				return {
					title: 'Just a moment...',
					pogo: null,
					h1: null,
					cfChallenge: true,
				};
			}

			close(): void {
				closed = true;
			}
		}

		const result = await checkWithWebView(
			FakeWebView,
			'https://downdetector.com/status/github/',
		);

		expect(result).toEqual({ ok: false, error: 'Cloudflare challenge page' });
		expect(evaluateCount).toBe(1);
		expect(closed).toBe(true);
	});

	test('times out stalled navigation and closes the WebView before falling back', async () => {
		let closed = false;

		class StalledWebView {
			navigate(): Promise<void> {
				return new Promise(() => {});
			}

			async evaluate(): Promise<unknown> {
				throw new Error('should not evaluate before navigating');
			}

			close(): void {
				closed = true;
			}
		}

		const result = await checkWithWebView(StalledWebView, 'about:blank', undefined, 1);

		expect(result).toEqual({ ok: false, error: 'Bun.WebView timed out', retryWithCdp: true });
		expect(closed).toBe(true);
	});
});

describe(checkWithBrowser.name, () => {
	const url = 'https://downdetector.com/status/github/';
	const chromePath = 'C:\\Test Chrome\\chrome.exe';

	test('uses CDP when a present WebView cannot start', async () => {
		class UnusableWebView {
			constructor() {
				throw new Error('Failed to spawn Chrome');
			}

			async navigate(): Promise<void> {}
			async evaluate(): Promise<unknown> {
				return null;
			}
			close(): void {}
		}

		const result = await checkWithBrowser(
			url,
			chromePath,
			(target, chrome) => checkWithWebView(UnusableWebView, target, chrome),
			async (target, chrome) => {
				expect(target).toBe(url);
				expect(chrome).toBe(chromePath);
				return { ok: true, down: false };
			},
		);
		expect(result).toEqual({ ok: true, down: false });
	});

	test('releases a WebView after navigation fails and retains both errors if CDP fails', async () => {
		let closed = false;
		class NavigationFailure {
			async navigate(): Promise<void> {
				throw new Error('navigation failed');
			}

			async evaluate(): Promise<unknown> {
				return null;
			}
			close(): void {
				closed = true;
			}
		}

		const result = await checkWithBrowser(
			url,
			undefined,
			(target, chrome) => checkWithWebView(NavigationFailure, target, chrome),
			async () => {
				expect(closed).toBe(true);
				return { ok: false, error: 'no Chrome' };
			},
		);
		expect(result).toEqual({ ok: false, error: 'Bun.WebView: navigation failed; Chrome/CDP: no Chrome' });
	});

	test('retries a temporary WebView evaluation error without falling back to CDP', async () => {
		let evaluations = 0;
		class PendingPage {
			async navigate(): Promise<void> {}

			async evaluate(): Promise<unknown> {
				evaluations++;
				if (evaluations === 1) throw new Error('page is still navigating');
				return { title: 'GitHub status', h1: 'GitHub', pogo: { outage: false } };
			}

			close(): void {}
		}

		const result = await checkWithBrowser(
			url,
			undefined,
			(target, chrome) => checkWithWebView(PendingPage, target, chrome),
			async () => {
				throw new Error('CDP must not be called for a transient evaluation error');
			},
		);
		expect(result).toEqual({ ok: true, down: false });
		expect(evaluations).toBe(2);
	});

	test('does not launch a second browser when the site reports a challenge', async () => {
		const challenge = { ok: false, error: 'Cloudflare challenge page' } as const;
		const result = await checkWithBrowser(url, undefined, async () => challenge, async () => {
			throw new Error('CDP must not be called for a site challenge');
		});
		expect(result).toEqual(challenge);
	});
});

const verifyChrome = process.env.GITHUB_UP_VERIFY_CHROME === '1';

test.skipIf(!verifyChrome)('WebView and CDP launch with browser discovery and an explicit Chrome path', async () => {
	const chromePath = findChrome();
	if (chromePath === null) throw new Error('Chrome not found on this runner');

	const fixture = Bun.serve({
		hostname: '127.0.0.1',
		port: 0,
		fetch: () =>
			new Response(
				'<title>GitHub status</title><h1>GitHub</h1><script>window.PogoConfig = { outage: false };</script>',
				{ headers: { 'content-type': 'text/html' } },
			),
	});
	try {
		const url = fixture.url.href;
		for (const path of [undefined, chromePath]) {
			expect(await checkDownDetectorWithWebView(url, path)).toEqual({ ok: true, down: false });
			expect(
				await checkWithBrowser(url, path, async () => ({
					ok: false,
					error: 'simulated WebView launch failure',
					retryWithCdp: true,
				})),
			).toEqual({ ok: true, down: false });
		}
	} finally {
		fixture.stop(true);
	}
}, 100_000);
