import { describe, expect, test } from 'bun:test';

import { checkGitHub, fetchGitHubSummary } from '#github-up';
import { checkGitHubSource, summarizeExitCode } from '#github-up/cli/status';
import { cacheControlHeader, withSummaryBody, withSummaryFixture } from '#test/support/statuspage-fixture.ts';

test('a summary caller can cancel its own fetch and inspect the transport cause', async () => {
	const controller = new AbortController();
	const cause = new TypeError('fetch failed', { cause: new Error('socket reset') });
	const result = await fetchGitHubSummary({
		signal: controller.signal,
		fetch: async (url, init) => {
			expect(url.href).toBe('https://www.githubstatus.com/api/v2/summary.json');
			expect(init?.signal).toBe(controller.signal);
			controller.abort(cause);
			throw init?.signal?.reason;
		},
	});
	expect(result).toMatchObject({ kind: 'unknown', step: 'connect', cause });
});

test('only the raw summary API forwards explicit request headers', async () => {
	const options = {
		headers: new Headers({ 'x-test-header': 'raw-summary' }),
		fetch: async (_url: URL, init?: RequestInit) =>
			new Response(new Headers(init?.headers).get('x-test-header') ?? 'no request header', { status: 503 }),
	};

	expect(await fetchGitHubSummary(options)).toMatchObject({
		kind: 'unknown',
		step: 'http',
		reason: 'Request failed with status code 503: raw-summary',
	});
	expect(await checkGitHub(undefined, options)).toMatchObject({
		kind: 'unknown',
		reason: 'Request failed with status code 503: no request header',
		failure: { stage: 'http', status: 503 },
	});
});

test('the summary result distinguishes a failed response body from malformed JSON', async () => {
	const cause = new Error('connection reset mid-body');
	const broken = new Response(new ReadableStream({ start: (stream) => stream.error(cause) }));
	expect(await fetchGitHubSummary({ fetch: async () => broken })).toMatchObject({
		kind: 'unknown',
		step: 'read',
		status: 200,
		cause,
	});
	expect(await fetchGitHubSummary({ fetch: async () => new Response('{') })).toMatchObject({
		kind: 'unknown',
		step: 'parse',
		status: 200,
		cause: expect.any(SyntaxError),
	});
});

test('preserves a read failure on an HTTP error response', async () => {
	const cause = new DOMException('deadline expired', 'AbortError');
	const response = new Response(
		new ReadableStream({
			start: (stream) => stream.error(cause),
		}),
		{ status: 503, statusText: 'Service Unavailable', headers: { 'retry-after': '30' } },
	);

	const result = await fetchGitHubSummary({ fetch: async () => response });
	expect(result).toMatchObject({
		kind: 'unknown',
		step: 'read',
		status: 503,
		reason: 'Request failed with status code 503: Service Unavailable',
	});
	expect(result.headers?.get('retry-after')).toBe('30');
	if (result.kind === 'unknown') expect(result.cause).toBe(cause);
});

test('reports an HTTP error when the error body was read successfully', async () => {
	const result = await fetchGitHubSummary({
		fetch: async () => new Response('try again later', { status: 503 }),
	});
	expect(result).toMatchObject({
		kind: 'unknown',
		step: 'http',
		status: 503,
		reason: 'Request failed with status code 503: try again later',
	});
});

describe('checkGitHub', () => {
	test('passes the URL and signal to an injected Fetch and preserves the transport cause', async () => {
		const { signal } = new AbortController();
		const transport = Object.assign(new Error('connection reset'), { code: 'ECONNRESET' });
		const cause = new TypeError('fetch failed', { cause: transport });

		const result = await checkGitHub(undefined, {
			signal,
			fetch: async (url, init) => {
				expect(url.href).toBe('https://www.githubstatus.com/api/v2/summary.json');
				expect(init?.signal).toBe(signal);
				throw cause;
			},
		});

		expect(result).toMatchObject({ kind: 'unknown', reason: 'fetch failed', failure: { stage: 'request' } });
		if (result.kind === 'unknown' && result.failure.stage === 'request') {
			expect(result.failure.cause).toBe(cause);
			expect(cause.cause).toBe(transport);
		}
	});

	test('honors a prototype-backed signal and Fetch', async () => {
		const controller = new AbortController();
		const cause = new Error('page deadline');
		let calls = 0;

		class RequestOptions {
			get signal() {
				return controller.signal;
			}

			async fetch(url: URL, init?: RequestInit) {
				expect(url.pathname).toBe('/api/v2/summary.json');
				expect(init?.signal).toBe(controller.signal);
				calls++;
				return new Response('try again later', { status: 503 });
			}
		}

		await withSummaryFixture('github-up.json', async ({ baseUrl, requests }) => {
			const options = new RequestOptions();
			expect(await checkGitHub(baseUrl, options)).toMatchObject({
				kind: 'unknown',
				failure: { stage: 'http', status: 503 },
			});
			controller.abort(cause);
			expect(await checkGitHub(baseUrl, options)).toEqual({
				kind: 'unknown',
				reason: 'page deadline',
				failure: { stage: 'request', cause },
			});
			expect(calls).toBe(1);
			expect(requests).toEqual([]);
		});
	});

	test('does not call Fetch if the signal was already aborted', async () => {
		const cause = new Error('page deadline');
		let calls = 0;
		const result = await checkGitHub(undefined, {
			signal: AbortSignal.abort(cause),
			fetch: async () => {
				calls++;
				return new Response();
			},
		});

		expect(calls).toBe(0);
		expect(result).toEqual({ kind: 'unknown', reason: 'page deadline', failure: { stage: 'request', cause } });
	});

	test('aborts a pending request through global Fetch', async () => {
		const controller = new AbortController();
		const received = Promise.withResolvers<void>();
		const release = Promise.withResolvers<Response>();
		const server = Bun.serve({
			port: 0,
			hostname: '127.0.0.1',
			fetch: () => {
				received.resolve();
				return release.promise;
			},
		});
		try {
			const pending = checkGitHub(server.url, { signal: controller.signal });
			await received.promise;
			controller.abort();
			expect(await pending).toMatchObject({
				kind: 'unknown',
				failure: { stage: 'request', cause: expect.objectContaining({ name: 'AbortError' }) },
			});
		} finally {
			release.resolve(new Response());
			await server.stop(true);
		}
	});

	test('aborts a response after Fetch returns headers', async () => {
		const controller = new AbortController();
		const server = Bun.serve({
			port: 0,
			hostname: '127.0.0.1',
			fetch: () =>
				new Response(
					new ReadableStream({
						start(stream) {
							stream.enqueue(new TextEncoder().encode('{"status":'));
						},
					}),
					{ headers: { 'content-type': 'application/json' } },
				),
		});
		try {
			const result = await checkGitHub(server.url, {
				signal: controller.signal,
				fetch: async (url, init) => {
					const response = await fetch(url, init);
					setTimeout(() => controller.abort(), 0);
					return response;
				},
			});
			expect(result).toMatchObject({
				kind: 'unknown',
				failure: { stage: 'body', cause: expect.objectContaining({ name: 'AbortError' }) },
			});
			expect(result.headers?.get('content-type')).toBe('application/json');
		} finally {
			await server.stop(true);
		}
	});

	test('preserves a body-read failure and the response headers', async () => {
		const cause = new Error('stream interrupted');
		const response = new Response(
			new ReadableStream({
				pull(stream) {
					stream.error(cause);
				},
			}),
			{ headers: { 'cache-control': 'no-cache' } },
		);

		const result = await checkGitHub(undefined, { fetch: async () => response });
		expect(result).toMatchObject({
			kind: 'unknown',
			reason: 'stream interrupted',
			failure: { stage: 'body', status: 200 },
		});
		expect(result.headers).toBe(response.headers);
		if (result.kind === 'unknown' && result.failure.stage === 'body') {
			expect(result.failure.cause).toBe(cause);
		}
	});

	test('reports malformed JSON separately from an invalid summary', async () => {
		const response = new Response('not json');
		const result = await checkGitHub(undefined, { fetch: async () => response });
		expect(result).toMatchObject({
			kind: 'unknown',
			failure: { stage: 'json', cause: expect.any(SyntaxError) },
		});
		expect(result.headers).toBe(response.headers);
	});

	test('reports HTTP status without attempting to parse the error body', async () => {
		const response = new Response('try again later', { status: 503 });
		const result = await checkGitHub(undefined, { fetch: async () => response });
		expect(result).toEqual({
			headers: response.headers,
			kind: 'unknown',
			reason: 'Request failed with status code 503: try again later',
			failure: { stage: 'http', status: 503 },
		});
	});

	test('parses the down fixture summary', async () => {
		await withSummaryFixture('github-down.json', async (server) => {
			const result = await checkGitHub(server.baseUrl);

			expect(result.kind).toBe('ok');
			if (result.kind !== 'ok') {
				throw new Error(`expected ok result, got ${result.kind}`);
			}

			expect(result.summary.status.indicator).toBe('major');
			expect(result.summary.status.description).toBe('Partial System Outage');
			expect(result.summary.incidents[0]?.name).toBe(
				'Actions is experiencing degraded availability',
			);
			expect(
				result.summary.components
					.filter((component) => component.status !== 'operational')
					.map((component) => component.name),
			).toEqual(['Actions']);
			expect(server.requests).toEqual(['/api/v2/summary.json']);
		});
	});

	test('degrades to unknown when a 200 response has the wrong shape', async () => {
		await withSummaryBody({ hello: 'world' }, async (server) => {
			const result = await checkGitHub(server.baseUrl);

			expect(result).toMatchObject({
				kind: 'unknown',
				reason: 'unexpected response shape from status API',
				failure: { stage: 'summary' },
			});
		});
	});

	test('rejects incomplete summaries whose fields the row mapping reads', async () => {
		const bodies = [
			// status missing indicator/description
			{ status: {}, components: [], incidents: [] },
			// incident missing impact
			{
				status: { description: 'ok', indicator: 'none' },
				components: [],
				incidents: [{ name: 'x', status: 'investigating' }],
			},
		];

		for (const body of bodies) {
			await withSummaryBody(body, async (server) => {
				const result = await checkGitHub(server.baseUrl);

				expect(result).toMatchObject({
					kind: 'unknown',
					reason: 'unexpected response shape from status API',
				});
			});
		}
	});

	test('parses the up fixture summary', async () => {
		await withSummaryFixture('github-up.json', async (server) => {
			const result = await checkGitHub(server.baseUrl);

			expect(result.kind).toBe('ok');
			if (result.kind !== 'ok') {
				throw new Error(`expected ok result, got ${result.kind}`);
			}

			expect(result.summary.status.indicator).toBe('none');
			expect(result.headers.get('cache-control')).toBe(cacheControlHeader);
			expect(result.summary.status.description).toBe('All Systems Operational');
			expect(result.summary.incidents).toEqual([]);
			expect(
				result.summary.components
					.filter((component) => component.status !== 'operational')
					.map((component) => component.name),
			).toEqual([]);
			expect(server.requests).toEqual(['/api/v2/summary.json']);
		});
	});
});

describe('checkGitHubSource', () => {
	test('maps the down fixture to the internal row model', async () => {
		await withSummaryFixture('github-down.json', async (server) => {
			const row = await checkGitHubSource(server.baseUrl);

			expect(row).toEqual({
				source: 'github',
				indicator: 'major',
				summaryText: 'Partial System Outage',
				incidents: [
					{
						name: 'Actions is experiencing degraded availability',
						status: 'investigating',
					},
				],
				affectedComponents: [{ name: 'Actions', status: 'partial_outage' }],
			});
			expect(server.requests).toEqual(['/api/v2/summary.json']);
		});
	});

	test('maps the up fixture to the internal row model', async () => {
		await withSummaryFixture('github-up.json', async (server) => {
			const row = await checkGitHubSource(server.baseUrl);

			expect(row).toEqual({
				source: 'github',
				indicator: 'none',
				summaryText: 'All Systems Operational',
				incidents: null,
				affectedComponents: null,
			});
			expect(server.requests).toEqual(['/api/v2/summary.json']);
		});
	});

	test('keeps summary text aligned with promoted severity', async () => {
		await withSummaryBody(
			{
				page: {
					id: 'page',
					name: 'GitHub',
					time_zone: 'Etc/UTC',
					updated_at: '2026-06-22T00:00:00.000Z',
					url: 'https://www.githubstatus.com',
				},
				components: [
					{
						name: 'Actions',
						status: 'partial_outage',
					},
				],
				incidents: [
					{
						impact: 'major',
						name: 'Elevated Error Rates',
						status: 'investigating',
					},
				],
				scheduled_maintenances: [],
				status: {
					description: 'Minor Service Outage',
					indicator: 'minor',
				},
			},
			async (server) => {
				const row = await checkGitHubSource(server.baseUrl);

				expect(row.indicator).toBe('major');
				expect(row.summaryText).toBe('Major Service Outage (reported minor)');
				expect(server.requests).toEqual(['/api/v2/summary.json']);
			},
		);
	});

	test('promotes many degraded components above a minor report', async () => {
		await withSummaryBody(
			{
				page: {
					id: 'page',
					name: 'GitHub',
					time_zone: 'Etc/UTC',
					updated_at: '2026-07-04T00:00:00.000Z',
					url: 'https://www.githubstatus.com',
				},
				components: [
					{ name: 'Actions', status: 'degraded_performance' },
					{ name: 'Codespaces', status: 'degraded_performance' },
					{ name: 'Packages', status: 'degraded_performance' },
					{ name: 'Pages', status: 'degraded_performance' },
				],
				incidents: [
					{
						impact: 'minor',
						name: 'Elevated errors across multiple services',
						status: 'investigating',
					},
				],
				scheduled_maintenances: [],
				status: {
					description: 'Partially Degraded Service',
					indicator: 'minor',
				},
			},
			async (server) => {
				const row = await checkGitHubSource(server.baseUrl);

				expect(row.indicator).toBe('major');
				expect(row.summaryText).toBe('Major Service Outage (reported minor)');
				expect(server.requests).toEqual(['/api/v2/summary.json']);
			},
		);
	});

	test('derives exit codes from the normalized indicator', async () => {
		await withSummaryFixture('github-down.json', async (downServer) => {
			const downRow = await checkGitHubSource(downServer.baseUrl);

			await withSummaryFixture('github-up.json', async (upServer) => {
				const upRow = await checkGitHubSource(upServer.baseUrl);

				expect(summarizeExitCode([downRow])).toBe(2);
				expect(summarizeExitCode([upRow])).toBe(0);
			});
		});
	});
});
