import { type ChildProcess, spawn, spawnSync } from 'node:child_process';
import { accessSync, constants, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, posix, win32 } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

import {
	BROWSER_CANDIDATES,
	CHROME_PATH_ENV,
	MACOS_CHROME_PATHS,
	WINDOWS_CHROME_ROOT_ENV_VARS,
	WINDOWS_CHROME_SUFFIX_SEGMENTS,
} from '#github-up/lib/constants';

/** Represents a launched headless browser instance. */
type LaunchedBrowser = {
	/** The child process of the launched browser. */
	proc: ChildProcess;
	/** The temporary user data directory used by the browser. */
	userDataDir: string;
	/** The base URL for the browser's CDP endpoint (e.g., `'http://localhost:9222'`). */
	base: string;
};

/** Represents the result of attempting to launch a browser, including success or failure information. */
type LaunchBrowserResult =
	| { ok: true; browser: LaunchedBrowser }
	| { ok: false; error: string };

/** Whether `path` is a regular file that the current user can execute. */
function isExecutableFile(path: string): boolean {
	try {
		accessSync(path, constants.X_OK);
		return statSync(path).isFile();
	} catch {
		return false;
	}
}

/** Searches the absolute `$PATH` directories for each name, in order of preference. */
function lookupOnPath(names: readonly string[], path = '', isExecutable = isExecutableFile): string | null {
	const directories = path.split(posix.delimiter).filter(posix.isAbsolute);
	for (const name of names) {
		for (const directory of directories) {
			const candidate = posix.join(directory, name);
			if (isExecutable(candidate)) return candidate;
		}
	}

	return null;
}

function isAbsoluteWindowsPath(path: string): boolean {
	// A single leading separator uses the current drive.
	return win32.isAbsolute(path) && win32.parse(path).root.length > 1;
}

/** Searches known install directories only, never the working directory or PATH. */
function findWindowsChrome(env = process.env, isExecutable = isExecutableFile): string | null {
	for (const segments of WINDOWS_CHROME_SUFFIX_SEGMENTS) {
		for (const rootVar of WINDOWS_CHROME_ROOT_ENV_VARS) {
			const root = env[rootVar];
			if (!root || !isAbsoluteWindowsPath(root)) continue;
			const candidate = win32.join(root, ...segments);
			if (isExecutable(candidate)) return candidate;
		}
	}

	return null;
}

/**
 * Locates a Chromium-family executable.
 *
 * Resolution order: explicit `chromePath` argument, then the
 * {@link CHROME_PATH_ENV} environment variable, then platform discovery
 * (standard install directories on Windows, `$PATH` + app bundles on
 * macOS, `$PATH` elsewhere).
 */
function findChrome(
	chromePath?: string,
	env = process.env,
	platform = process.platform,
	isExecutable = isExecutableFile,
): string | null {
	const override = chromePath ?? env[CHROME_PATH_ENV];
	if (override) return isExecutable(override) ? override : null;
	if (platform === 'win32') return findWindowsChrome(env, isExecutable);

	const onPath = lookupOnPath(BROWSER_CANDIDATES, env.PATH, isExecutable);
	if (onPath !== null || platform !== 'darwin') return onPath;

	return MACOS_CHROME_PATHS.find((path) => isExecutable(path)) ?? null;
}

/** Waits for the Chrome DevTools Protocol (CDP) endpoint to become available at the specified base URL within a given timeout.
 *
 * @param base - The base URL of the CDP endpoint, e.g., `'http://localhost:9222'`.
 * @param signal - The deadline for the CDP endpoint to become available.
 * @returns A promise that resolves to `true` if the CDP endpoint became available within the timeout, or `false` if it did not.
 */
async function waitForCdp(base: string, signal: AbortSignal): Promise<boolean> {
	while (!signal.aborted) {
		try {
			const response = await fetch(`${base}/json/version`, { signal });
			if (response.ok) return true;
		} catch {
			// retry until deadline
		}

		if (!signal.aborted) await sleep(100);
	}

	return false;
}

/** Reads the CDP port Chrome chose from the `DevToolsActivePort` file it
 * writes into the user data dir when launched with `--remote-debugging-port=0`
 * (letting the OS pick a free port instead of racing other processes for a
 * hardcoded one).
 *
 * @param userDataDir - The temporary user data directory passed to Chrome.
 * @param timeoutMs - The maximum time to wait for Chrome to write the file, in milliseconds.
 * @returns A promise that resolves to the port number, or `null` if the file never appeared.
 */
async function readDevToolsPort(
	userDataDir: string,
	timeoutMs: number,
): Promise<number | null> {
	// biome-ignore lint/security/noSecrets: Chrome's well-known port-file name, not a secret
	const portFile = join(userDataDir, 'DevToolsActivePort');
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		try {
			const firstLine = readFileSync(portFile, 'utf8').split('\n')[0]?.trim();
			const port = Number(firstLine);
			if (Number.isInteger(port) && port > 0) return port;
		} catch {
			// not written yet; retry until deadline
		}

		await sleep(100);
	}

	return null;
}

/** Launches a headless Chrome browser with a temporary user data directory and remote debugging enabled.
 *
 * @param chrome - The path to the Chrome executable to launch.
 * @param signal - An optional overall deadline to honor during startup.
 * @returns A promise that resolves to a `LaunchBrowserResult` indicating success or failure, including the launched browser instance on success or an error message on failure.
 */
async function launchBrowser(chrome: string, signal?: AbortSignal): Promise<LaunchBrowserResult> {
	let userDataDir: string;
	try {
		userDataDir = mkdtempSync(join(tmpdir(), 'github-up-'));
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		return { ok: false, error: `mkdtemp failed: ${message}` };
	}

	const proc = spawn(
		chrome,
		[
			'--headless=new',
			'--disable-gpu',
			'--no-sandbox',
			'--disable-blink-features=AutomationControlled',
			'--window-size=1920,1080',
			`--user-data-dir=${userDataDir}`,
			'--remote-debugging-port=0',
			'--user-agent=Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/147.0.0.0 Safari/537.36',
			'about:blank',
		],
		{ stdio: 'ignore' },
	);
	// A failed exec (e.g. ENOENT/EACCES) or an early exit must surface its own
	// message immediately, not burn the port-file wait and report a generic
	// CDP timeout. The listener also keeps the 'error' event from crashing the
	// process unhandled.
	const launchFailure = new Promise<{ failed: string }>((resolve) => {
		proc.once('error', (error) => resolve({ failed: error.message }));
		proc.once('exit', (code, signal) =>
			resolve({
				failed: `Chrome exited before CDP came up (${signal ?? code ?? 'unknown'})`,
			}));
	});

	const outcome = await Promise.race([
		readDevToolsPort(userDataDir, 5000),
		launchFailure,
	]);
	if (typeof outcome !== 'number') {
		cleanupBrowser(proc, userDataDir);
		return {
			ok: false,
			error: outcome === null
				? 'CDP endpoint never came up'
				: `Chrome launch failed: ${outcome.failed}`,
		};
	}

	const base = `http://localhost:${outcome}`;
	const ready = AbortSignal.timeout(5000);
	if (!(await waitForCdp(base, signal ? AbortSignal.any([signal, ready]) : ready))) {
		cleanupBrowser(proc, userDataDir);
		return { ok: false, error: 'CDP endpoint never came up' };
	}

	return { ok: true, browser: { proc, userDataDir, base } };
}

/** Cleans up a launched browser instance by killing the process and removing the temporary user data directory.
 *
 * @param proc - The child process of the launched browser to kill.
 * @param userDataDir - The path to the temporary user data directory to remove.
 */
function cleanupBrowser(proc: ChildProcess, userDataDir: string): void {
	// `proc.kill()` only signals the parent. On Windows, Chrome's child
	// processes keep handles on the user-data-dir, so we kill the whole tree
	// (taskkill /t) to release the locks before removing the directory.
	const systemRoot = process.env.SystemRoot;
	if (process.platform === 'win32' && proc.pid !== undefined && systemRoot && isAbsoluteWindowsPath(systemRoot)) {
		const taskkill = win32.join(systemRoot, 'System32', 'taskkill.exe');
		const result = spawnSync(taskkill, ['/pid', String(proc.pid), '/t', '/f'], { timeout: 2000 });
		if (result.status !== 0) proc.kill();
	} else {
		proc.kill();
	}

	try {
		rmSync(userDataDir, {
			recursive: true,
			force: true,
			maxRetries: 5,
			retryDelay: 100,
		});
	} catch {
		// Best-effort: a lingering Windows lock can keep the temp dir around.
		// It lives under the OS temp dir and gets reaped later; a failed
		// cleanup must never mask or replace the actual status result.
	}
}

export { cleanupBrowser, findChrome, findWindowsChrome, launchBrowser };
export type { LaunchedBrowser };
