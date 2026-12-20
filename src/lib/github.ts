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

interface GitHubSummaryOptions extends CheckGitHubOptions {
	baseUrl?: string | URL;
	headers?: HeadersInit;
}

type GitHubSummaryResult =
	| { kind: 'ok'; status: number; headers: Headers; summary: unknown }
	| { kind: 'unknown'; step: 'connect'; reason: string; cause: unknown; status?: never; headers?: never }
	| { kind: 'unknown'; step: 'http'; reason: string; status: number; headers: Headers; cause?: never }
	| { kind: 'unknown'; step: 'read' | 'parse'; reason: string; status: number; headers: Headers; cause: unknown };

function errorReason(cause: unknown): string {
	return cause instanceof Error ? cause.message : String(cause);
}

/** Fetch the public summary. Callers with their own schema can validate the JSON. */
async function fetchGitHubSummary({
	baseUrl = GITHUB_STATUS_BASE,
	fetch: transport,
	signal,
	headers: requestHeaders,
}: GitHubSummaryOptions = {}): Promise<GitHubSummaryResult> {
	let response: Response;
	try {
		signal?.throwIfAborted();
		const url = new URL(StatusAPIEndpoints.summary(), baseUrl);
		const init = signal || requestHeaders ? { signal, headers: requestHeaders } : undefined;
		response = transport ? await transport(url, init) : await fetch(url, init);
	} catch (cause) {
		return { kind: 'unknown', step: 'connect', reason: errorReason(cause), cause };
	}

	const { status, statusText, headers } = response;
	let body: string;
	try {
		body = await response.text();
	} catch (cause) {
		const reason = response.ok ? errorReason(cause) : `Request failed with status code ${status}: ${statusText}`;
		return { kind: 'unknown', step: 'read', reason, status, headers, cause };
	}

	if (!response.ok) {
		const message = body.length > 0 ? `: ${body}` : '';
		return { kind: 'unknown', step: 'http', reason: `Request failed with status code ${status}${message}`, status, headers };
	}

	try {
		const summary: unknown = JSON.parse(body);
		return { kind: 'ok', summary, status, headers };
	} catch (cause) {
		return { kind: 'unknown', step: 'parse', reason: errorReason(cause), status, headers, cause };
	}
}

/** Checks GitHub's Statuspage with the schema used by the CLI and browser. */
async function check(baseUrl: string | URL = GITHUB_STATUS_BASE, options: CheckGitHubOptions = {}): Promise<Result> {
	const fetched = await fetchGitHubSummary({ baseUrl, fetch: options.fetch, signal: options.signal });
	if (fetched.kind === 'unknown') {
		const { reason, headers, cause } = fetched;
		switch (fetched.step) {
			case 'connect':
				return { kind: 'unknown', reason, failure: { stage: 'request', cause } };
			case 'http':
				return { kind: 'unknown', reason, headers, failure: { stage: 'http', status: fetched.status } };
			case 'read':
				return { kind: 'unknown', reason, headers, failure: { stage: 'body', status: fetched.status, cause } };
			case 'parse':
				return { kind: 'unknown', reason, headers, failure: { stage: 'json', cause } };
		}
	}
	const { summary, headers } = fetched;
	return isSummary(summary)
		? { kind: 'ok', summary, headers }
		: { kind: 'unknown', reason: 'unexpected response shape from status API', headers, failure: { stage: 'summary' } };
}

export { check as checkGitHub, check as default, fetchGitHubSummary };
export type { GitHubSummaryOptions, GitHubSummaryResult };
