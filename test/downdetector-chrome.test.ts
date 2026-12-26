import { CHROME_PATH_ENV } from '#github-up/lib/constants';
import { checkWithBrowser } from '#github-up/lib/downdetector';
import { findChrome, findWindowsChrome } from '#github-up/lib/downdetector/chrome';
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, win32 } from 'node:path';

describe(findWindowsChrome.name, () => {
	test('looks up standard install paths without using PATH', () => {
		const programFiles = 'C:/Program Files';
		const localAppData = 'C:/Users/ci/AppData/Local';
		const found = win32.join(localAppData, 'Google', 'Chrome', 'Application', 'chrome.exe');
		const probes: string[] = [];
		const result = findWindowsChrome({ ProgramFiles: programFiles, LOCALAPPDATA: localAppData, PATH: 'D:/tools' }, (path) => {
			probes.push(path);
			return path === found;
		});

		expect(result).toBe(found);
		expect(probes[0]).toBe(win32.join(programFiles, 'Google', 'Chrome', 'Application', 'chrome.exe'));
		expect(probes.every((path) => path.startsWith(win32.normalize(programFiles)) || path.startsWith(win32.normalize(localAppData)))).toBe(true);
	});

	test('ignores install roots relative to the working directory or drive', () => {
		let probes = 0;
		expect(findWindowsChrome({ ProgramFiles: 'relative', 'ProgramFiles(x86)': 'C:relative', LOCALAPPDATA: '/drive-relative' }, () => {
			probes++;
			return true;
		})).toBeNull();
		expect(probes).toBe(0);
	});

	test('prefers a per-user Chrome over a system-wide Edge', () => {
		const edge = win32.join('C:/Program Files', 'Microsoft', 'Edge', 'Application', 'msedge.exe');
		const chrome = win32.join('C:/Users/ci/AppData/Local', 'Google', 'Chrome', 'Application', 'chrome.exe');
		const env = { ProgramFiles: 'C:/Program Files', LOCALAPPDATA: 'C:/Users/ci/AppData/Local' };
		expect(findChrome(undefined, env, 'win32', (path) => path === edge || path === chrome)).toBe(chrome);
	});
});

describe('findChrome discovery', () => {
	const only = (...paths: string[]) => (path: string) => paths.includes(path);

	test('prefers Chrome over Chromium across all PATH directories', () => {
		const isExecutable = only('/usr/local/bin/chromium', '/usr/bin/google-chrome');
		expect(findChrome(undefined, { PATH: '/usr/local/bin:/usr/bin' }, 'linux', isExecutable))
			.toBe('/usr/bin/google-chrome');
	});

	test('ignores empty and relative PATH entries', () => {
		const isExecutable = only('chromium', 'bin/chromium', '/usr/bin/chromium-browser');
		expect(findChrome(undefined, { PATH: ':bin:/usr/bin' }, 'linux', isExecutable))
			.toBe('/usr/bin/chromium-browser');
	});

	test('checks macOS app bundles after PATH', () => {
		const bundle = '/Applications/Chromium.app/Contents/MacOS/Chromium';
		const onPath = '/opt/homebrew/bin/chromium';
		const env = { PATH: '/opt/homebrew/bin' };
		expect(findChrome(undefined, env, 'darwin', only(bundle, onPath))).toBe(onPath);
		expect(findChrome(undefined, env, 'darwin', only(bundle))).toBe(bundle);
		expect(findChrome(undefined, env, 'linux', only(bundle))).toBeNull();
		expect(findChrome(undefined, {}, 'darwin', only())).toBeNull();
	});

	test('does not fall back when the override is unusable', () => {
		const env = { PATH: '/usr/bin', [CHROME_PATH_ENV]: '/missing/chrome' };
		expect(findChrome(undefined, env, 'linux', only('/usr/bin/chromium'))).toBeNull();
	});

	test('names an unusable override in the error', async () => {
		const result = await checkWithBrowser(
			'about:blank',
			'/no/such/chrome-binary',
			async () => ({ ok: false, error: 'unavailable', retryWithCdp: true }),
		);
		expect(result).toEqual({
			ok: false,
			error: 'Bun.WebView: unavailable; Chrome/CDP: no Chrome/Chromium executable at /no/such/chrome-binary',
		});
	});
});

describe('findChrome with real files', () => {
	let directory: string;

	beforeEach(() => {
		directory = mkdtempSync(join(tmpdir(), 'chrome-discovery-'));
	});

	afterEach(() => {
		rmSync(directory, { recursive: true });
	});

	test.skipIf(process.platform === 'win32')('accepts only executable regular files', () => {
		const chrome = join(directory, 'chromium');
		writeFileSync(chrome, '');
		expect(findChrome(chrome)).toBeNull();
		expect(findChrome(directory)).toBeNull();
		chmodSync(chrome, 0o755);
		expect(findChrome(chrome)).toBe(chrome);
		expect(findChrome(undefined, { PATH: directory }, 'linux')).toBe(chrome);
	});
});
