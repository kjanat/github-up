# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog], and this project adheres to [Semantic Versioning].

## [Unreleased]

- Chrome discovery finds `chromium-browser`, works without the `which` command
  and skips relative `PATH` entries.
- On Windows, discovery prefers a per-user Chrome over a system-wide Edge.
- If the path in `--chrome` or `GITHUB_UP_CHROME` is not an executable file,
  the error names that path.

## [0.2.0] - 2026-12-20

- `checkGitHub` accepts an abort signal and a custom Fetch implementation.
  Use `fetchGitHubSummary` for the raw GitHub Status response and separate
  connection, HTTP, body-read, and JSON errors.
- Downdetector runs Bun.WebView on the main thread, retries temporary page
  reads, and falls back to Chrome/CDP if WebView cannot start or navigate.
  A site challenge does not launch a second browser.
- On Windows, automatic Chrome discovery uses standard installation folders.
  `--chrome` and `GITHUB_UP_CHROME` still accept a custom path.
- If Chrome/CDP times out, Downdetector reports unavailable without blocking
  the GitHub Status result.
- Node.js 22.22.2 or newer and Bun 1.5 or newer are required when using
  their respective runtimes.

## [0.1.4] - 2026-07-22

- Updated to stable DreamCLI 3 and ansispeck 0.4.1.
- Kept `--quiet` silent, sent progress to stderr, and made custom help
  respect hyperlink settings and the `--` separator.
- Added a `--no-clean` build option and separated public type declaration
  generation from the other build outputs.

## [0.1.3] - 2026-07-11

- Added themed command help and highlighted component filter examples.
- Embedded package metadata so help and version commands no longer need to
  look up the manifest at runtime.

## [0.1.2] - 2026-07-10

- Migrated the CLI to DreamCLI 3 RC 7 and used package metadata for help links.
- Re-exported the Statuspage types `Component`, `Incident`, and `Summary`.

## [0.1.1] - 2026-07-10

- Updated the package homepage and switched npm releases to trusted publishing.

## [0.1.0] - 2026-07-10

- First npm release under the `github-up` name.

[Unreleased]: https://github.com/kjanat/github-up/compare/v0.2.0...HEAD
[0.2.0]: https://github.com/kjanat/github-up/compare/v0.1.4...v0.2.0
[0.1.4]: https://github.com/kjanat/github-up/compare/v0.1.3...v0.1.4
[0.1.3]: https://github.com/kjanat/github-up/compare/v0.1.2...v0.1.3
[0.1.2]: https://github.com/kjanat/github-up/compare/v0.1.1...v0.1.2
[0.1.1]: https://github.com/kjanat/github-up/compare/v0.1.0...v0.1.1
[0.1.0]: https://github.com/kjanat/github-up/releases/tag/v0.1.0
[Keep a Changelog]: https://keepachangelog.com/en/2.0.0/
[Semantic Versioning]: https://semver.org/spec/v2.0.0.html
