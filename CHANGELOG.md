# Changelog

## Unreleased

### Fixed

- Downdetector falls back to Chrome/CDP if Bun.WebView cannot start or navigate. Temporary page-evaluation failures are retried within the existing deadline, and a challenge page does not start another browser.
- On Windows, Chrome/CDP discovery checks standard install directories rather than the working directory or PATH. Use `--chrome` or `GITHUB_UP_CHROME` for a custom install.
- A stalled Chrome/CDP check times out and closes the browser instead of leaving the command waiting.

### Changed

- Node.js 22.22.2 or later is required.
