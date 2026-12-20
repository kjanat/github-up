import { checkGitHub, fetchGitHubSummary } from '#github-up/lib/github';

export default { checkGitHub };
export { checkGitHub, fetchGitHubSummary };

export type { CheckGitHubFailure, CheckGitHubOptions, ComponentStatus, IncidentImpactValue, IncidentStatusValue, Result } from '#github-up/types';
export type { Component, Incident, Summary } from '#github-up/types';

export type { GitHubSummaryOptions, GitHubSummaryResult } from '#github-up/lib/github';
