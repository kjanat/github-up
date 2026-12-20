import type { Component, IncidentImpact, IncidentStatus, Summary } from 'statuspage.io';

/** String values of `statuspage.io`'s {@linkcode IncidentImpact} enum. */
type IncidentImpactValue = `${IncidentImpact}`;

/** String values of `statuspage.io`'s {@linkcode IncidentStatus} enum. */
type IncidentStatusValue = `${IncidentStatus}`;

/** Status for the state of a service.
 * - `'unavailable'` when a source can't be reached. */
type Indicator = IncidentImpactValue | 'unavailable';

/** The closed set of component statuses `statuspage.io` emits.
 *
 * Hand-rolled because upstream types {@linkcode Component["status"]} as `string`. */
type ComponentStatus =
	| 'operational'
	| 'degraded_performance'
	| 'partial_outage'
	| 'major_outage'
	| 'under_maintenance' // unsure?
	| Component['status'];

/** A signal represents the outcome of a status check. */
type Signal =
	| {
		/** The check was successful. */
		ok: true;
		/** The service is down. */
		down: true;
		/** The reason for the downtime. */
		reason: string;
	}
	| {
		/** The check was successful. */
		ok: true;
		/** The service is up. */
		down: false;
		/** Downdetector's own heading text, surfaced when it reports elevated
		 * user reports that fall short of its `outage` flag (e.g. "User reports
		 * show possible problems with X"). Omitted when the heading carries no
		 * such signal. */
		note?: string;
	}
	| {
		/** The check failed. */
		ok: false;
		/** The reason for the failure. */
		error: string;
	};

/** Overrides for the GitHub Status request. */
type CheckGitHubOptions = {
	/** Cancels the request and response-body read. */
	signal?: AbortSignal;
	/** Defaults to global Fetch. A custom implementation must honor the signal. */
	fetch?: (url: URL, init?: RequestInit) => Promise<Response>;
};

/** The failed stage, with the original error or rejection value when available. */
type CheckGitHubFailure =
	| { stage: 'request'; cause: unknown }
	| { stage: 'body'; status: number; cause: unknown }
	| { stage: 'json'; cause: unknown }
	| { stage: 'summary' }
	| { stage: 'http'; status: number };

/** The result of a status check. */
type Result =
	| {
		/** Headers from the response, included when available for debugging purposes. */
		headers: Headers;
		/** A discriminant property that indicates the type of result.
		 * - `'ok'` for a successful summary. */
		kind: 'ok';
		/** The summary of the status page, included when the result is 'ok'. @see {@linkcode Summary} */
		summary: Summary;
	}
	| {
		/** Headers from the response, included when available for debugging purposes. */
		headers?: Headers;
		/** A discriminant property that indicates the type of result.
		 * - `'unknown'` for an unknown state. */
		kind: 'unknown';
		/** The reason for the unknown state. */
		reason: string;
		/** Structured failure details for callers that need more than the message. */
		failure: CheckGitHubFailure;
	};

export type { CheckGitHubFailure, CheckGitHubOptions, ComponentStatus, IncidentImpactValue, IncidentStatusValue, Indicator, Result, Signal };

export type { Component, Incident, Summary } from 'statuspage.io';
