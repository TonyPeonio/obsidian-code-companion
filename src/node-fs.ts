// Node implementations of the core's injected pieces: the git runner and reading source files
// outside the vault. Desktop only; no Obsidian import.

import { execFileSync } from "child_process";
import * as fs from "fs";
import * as path from "path";
import type { RunGit } from "./core/git";
import type { ReadFile } from "./core/todos";

/**
 * Where git can be, in PATH order. Only absolute entries count: an empty or relative one (and on
 * Windows a bare `git`) would be looked up in the working directory, which is the scanned repository.
 */
export function gitCandidates(env: NodeJS.ProcessEnv = process.env, platform: string = process.platform): string[] {
	if (platform !== "win32") {
		const dirs = (env.PATH ?? "/usr/bin:/bin").split(":");
		return dirs.filter((d) => path.posix.isAbsolute(d)).map((d) => path.posix.join(d, "git"));
	}
	// Windows writes `Path`; only `process.env` itself ignores the case.
	const key = Object.keys(env).find((k) => k.toUpperCase() === "PATH");
	const dirs = ((key && env[key]) || "").split(";").map((d) => d.replace(/^"|"$/g, ""));
	// `\tools` has no drive, so it depends on the working directory too. git.cmd and git.bat cannot run without a shell.
	return dirs.filter((d) => path.win32.isAbsolute(d) && path.win32.parse(d).root.length > 1).map((d) => path.win32.join(d, "git.exe"));
}

/**
 * The absolute path of the git to run in `repoPath`, or null. A git inside that repository or one of `otherRepos` is
 * never used. Only `repoPath` is read from disk: another one may be on a drive that is away, which blocks for long.
 */
export function findGit(repoPath: string, otherRepos: string[] = [], env: NodeJS.ProcessEnv = process.env): string | null {
	const repos = [realPath(repoPath), ...[repoPath, ...otherRepos].filter((r) => r.trim()).map((r) => path.resolve(r.trim()))];
	const inRepo = (git: string) => [git, realPath(git), realPath(path.dirname(git))].some((p) => repos.some((repo) => isInside(p, repo)));
	return gitCandidates(env).find((git) => isExecutable(git) && !inRepo(git)) ?? null;
}

/** `p` with links and Windows short names resolved; as given when it cannot be read. */
function realPath(p: string): string {
	try {
		return fs.realpathSync.native(p);
	} catch {
		return path.resolve(p);
	}
}

function isInside(p: string, dir: string): boolean {
	const rel = path.relative(dir, p);
	return !path.isAbsolute(rel) && rel.split(path.sep)[0] !== "..";
}

function isExecutable(p: string): boolean {
	try {
		fs.accessSync(p, fs.constants.X_OK);
		return fs.statSync(p).isFile();
	} catch {
		return false;
	}
}

/** `git <args>` in `cwd`, with `git` from `findGit`; throws with git's stderr when it fails. */
export function makeRunGit(cwd: string, git: string): RunGit {
	return (args: string[]) =>
		execFileSync(git, args, {
			cwd,
			encoding: "utf8",
			timeout: 20_000,
			windowsHide: true,
			stdio: ["ignore", "pipe", "pipe"],
			maxBuffer: 32 * 1024 * 1024,
		});
}

/** True when `--version` works for this git. */
export function gitAvailable(git: string): boolean {
	try {
		execFileSync(git, ["--version"], { encoding: "utf8", timeout: 5000, windowsHide: true, stdio: ["ignore", "pipe", "ignore"] });
		return true;
	} catch {
		return false;
	}
}

export function isDirectory(p: string): boolean {
	try {
		return fs.statSync(p).isDirectory();
	} catch {
		return false;
	}
}

const MAX_SOURCE_BYTES = 1024 * 1024;

/** Reads a source file for the TODO scan; null when missing, over 1 MB, or binary (NUL in the first 8 KB). */
export const readSourceFile: ReadFile = (absPath: string): string | null => {
	try {
		const st = fs.statSync(absPath);
		if (!st.isFile() || st.size > MAX_SOURCE_BYTES) return null;
		const buf = fs.readFileSync(absPath);
		const head = buf.subarray(0, Math.min(buf.length, 8192));
		if (head.includes(0)) return null;
		return buf.toString("utf8");
	} catch {
		return null;
	}
};
