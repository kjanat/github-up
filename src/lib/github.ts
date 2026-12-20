import { GITHUB_STATUS_BASE } from '#github-up/lib/constants';
import { StatusAPIEndpoints } from '#github-up/lib/github/endpoints';
import type { CheckGitHubOptions, Result, Summary } from '#github-up/types';

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNamedStatusItem(value: unknown): boolean {
	return isRecord(value)
		&& typeof value.name === 'string'
		&& typeof value.status === 'string';
}

function isStatus(value: unknown): boolean {
	return isRecord(value)
		&& typeof value.indicator === 'string'
		&& typeof value.description === 'string';
}

function isIncident(value: unknown): boolean {
	return isNamedStatusItem(value)
		&& isRecord(value)
		&& typeof value.impact === 'string';
}

/** Structural check for the parts of a Statuspage summary this package reads
 * or re-exports (`status`, `components`, `incidents`), so a 200 from a proxy
 * or captive portal degrades to `unknown` instead of producing a wrong row or
 * crashing downstream. */
function isSummary(value: unknown): value is Summary {
	return isRecord(value)
		&& isStatus(value.status)
		&& Array.isArray(value.components)
		&& value.components.every(isNamedStatusItem)
		&& Array.isArray(value.incidents)
		&& value.incidents.every(isIncident);
}

function errorMessage(cause: unknown): string {
	return cause instanceof Error ? cause.message : String(cause);
}

/** Checks GitHub's Statuspage. Cancellation and other failures resolve to an unknown result. */
async function check(
	baseUrl: string | URL = GITHUB_STATUS_BASE,
	{ fetch: fetchImplementation, signal }: CheckGitHubOptions = {},
): Promise<Result> {
	let response: Response;
	try {
		signal?.throwIfAborted();
		const url = new URL(StatusAPIEndpoints.summary(), baseUrl);
		const init = signal ? { signal } : undefined;
		response = fetchImplementation ? await fetchImplementation(url, init) : await fetch(url, init);
	} catch (cause) {
		return { kind: 'unknown', reason: errorMessage(cause), failure: { stage: 'request', cause } };
	}

	const { headers, status, statusText } = response;
	let body: string;
	try {
		body = await response.text();
	} catch (cause) {
		return {
			headers,
			kind: 'unknown',
			reason: response.ok ? errorMessage(cause) : `Request failed with status code ${status}: ${statusText}`,
			failure: { stage: 'body', status, cause },
		};
	}

	if (!response.ok) {
		const message = body.length > 0 ? `: ${body}` : '';
		return {
			headers,
			kind: 'unknown',
			reason: `Request failed with status code ${status}${message}`,
			failure: { stage: 'http', status },
		};
	}

	let parsed: unknown;
	try {
		parsed = JSON.parse(body);
	} catch (cause) {
		return { headers, kind: 'unknown', reason: errorMessage(cause), failure: { stage: 'json', cause } };
	}

	if (!isSummary(parsed)) {
		return {
			headers,
			kind: 'unknown',
			reason: 'unexpected response shape from status API',
			failure: { stage: 'summary' },
		};
	}

	return { headers, kind: 'ok', summary: parsed };
}

export { check as checkGitHub, check as default };
