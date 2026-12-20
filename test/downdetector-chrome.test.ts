import { findWindowsChrome } from '#github-up/lib/downdetector/chrome';
import { describe, expect, test } from 'bun:test';
import { win32 } from 'node:path';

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
});
