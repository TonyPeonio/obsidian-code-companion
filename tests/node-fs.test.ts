import { execFileSync } from "child_process";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import CodeCompanionPlugin from "../src/main";
import { findGit, gitCandidates } from "../src/node-fs";
import { DEFAULT_SETTINGS } from "../src/settings";

vi.mock("child_process", () => ({ execFileSync: vi.fn() }));

const GIT = process.platform === "win32" ? "git.exe" : "git";

let tmp: string;
let repo: string;
let bin: string;

/** Writes a text file named like git; nothing here is ever run, `execFileSync` is a mock. */
function putGit(dir: string): string {
	fs.mkdirSync(dir, { recursive: true });
	const file = path.join(dir, GIT);
	fs.writeFileSync(file, "inert text, not a program\n", { mode: 0o755 });
	return file;
}

const pathOf = (...dirs: string[]) => dirs.join(path.delimiter);

beforeEach(() => {
	tmp = fs.mkdtempSync(path.join(os.tmpdir(), "code-companion-"));
	repo = path.join(tmp, "repo");
	bin = path.join(tmp, "bin");
	fs.mkdirSync(repo);
	fs.mkdirSync(bin);
	vi.mocked(execFileSync).mockReset();
});

afterEach(() => {
	vi.unstubAllEnvs();
	fs.rmSync(tmp, { recursive: true, force: true });
});

describe("gitCandidates", () => {
	it("keeps only the fully qualified entries of a Windows PATH, without their quotes", () => {
		const dirs = ["", ".", "bin", "..\\bin", "C:bin", "\\tools", "/tools", '"C:\\Program Files\\Git\\cmd"', '""', '"C:\\half', "D:\\scoop\\shims\\", "\\\\server\\tools", ""];
		const expected = ["C:\\Program Files\\Git\\cmd\\git.exe", "C:\\half\\git.exe", "D:\\scoop\\shims\\git.exe", "\\\\server\\tools\\git.exe"];
		for (const key of ["PATH", "Path", "path"]) expect(gitCandidates({ OTHER: "C:\\x", [key]: dirs.join(";") }, "win32")).toEqual(expected);
	});

	it("has nothing to offer on Windows without a PATH, never the bare name", () => {
		expect(gitCandidates({}, "win32")).toEqual([]);
		expect(gitCandidates({ Path: "" }, "win32")).toEqual([]);
	});

	it("skips empty and relative entries elsewhere, and covers the short PATH of a macOS app", () => {
		expect(gitCandidates({ PATH: ":.:bin:/opt/homebrew/bin:/usr/bin/:" }, "darwin")).toEqual(["/opt/homebrew/bin/git", "/usr/bin/git"]);
		expect(gitCandidates({ PATH: "/usr/bin:/bin:/usr/sbin:/sbin" }, "darwin")[0]).toBe("/usr/bin/git");
		expect(gitCandidates({}, "linux")).toEqual(["/usr/bin/git", "/bin/git"]);
	});
});

describe("findGit", () => {
	it("takes the first git on PATH that is a file", () => {
		fs.mkdirSync(path.join(tmp, "folder", GIT), { recursive: true });
		const git = putGit(bin);
		putGit(path.join(tmp, "later"));
		expect(findGit(repo, [], { PATH: pathOf(path.join(tmp, "missing"), path.join(tmp, "folder"), bin, path.join(tmp, "later")) })).toBe(git);
	});

	it("skips a PATH entry inside a repository, also when either is reached through a link", () => {
		putGit(path.join(repo, "tools"));
		const link = path.join(tmp, "link");
		fs.symlinkSync(repo, link, "junction");
		const inside = pathOf(repo, path.join(repo, "tools"), path.join(link, "tools"));
		expect(findGit(repo, [], { PATH: inside })).toBeNull();
		expect(findGit(link, [], { PATH: inside })).toBeNull();
		const git = putGit(bin);
		expect(findGit(repo, [], { PATH: pathOf(inside, bin) })).toBe(git);
	});

	it("skips a link inside the repository that leads out of it", () => {
		putGit(path.join(tmp, "outside"));
		const link = path.join(repo, "tools");
		fs.symlinkSync(path.join(tmp, "outside"), link, "junction");
		expect(findGit(repo, [], { PATH: link })).toBeNull();
	});

	it("skips a git in another repository without reading that repository from disk", () => {
		const other = path.join(fs.realpathSync.native(tmp), "other");
		putGit(path.join(other, "tools"));
		const link = path.join(tmp, "link");
		fs.symlinkSync(other, link, "junction");
		const git = putGit(bin);
		const read = vi.spyOn(fs.realpathSync, "native");
		const away = path.join(tmp, "away");
		expect(findGit(repo, [other, away], { PATH: pathOf(path.join(other, "tools"), path.join(link, "tools"), bin) })).toBe(git);
		const paths = read.mock.calls.map((c) => c[0]);
		read.mockRestore();
		expect(paths).toContain(repo);
		expect(paths).not.toContain(other);
		expect(paths).not.toContain(away);
	});

	it("does not take a sibling folder or an empty repository path for the repository", () => {
		const git = putGit(path.join(tmp, "repo-tools"));
		expect(findGit(repo, ["", " "], { PATH: path.dirname(git) })).toBe(git);
	});
});

describe("the git the plugin runs", () => {
	interface Internals {
		settings: typeof DEFAULT_SETTINGS;
		validateRepo(path: string): { ok: boolean; error?: string };
	}
	const newPlugin = (repos: string[] = []): Internals => {
		const plugin = new (CodeCompanionPlugin as unknown as new () => Internals)();
		plugin.settings = { ...DEFAULT_SETTINGS, repos: repos.map((p) => ({ name: path.basename(p), path: p })) };
		return plugin;
	};
	const filesRun = () => [...new Set(vi.mocked(execFileSync).mock.calls.map((c) => c[0]))];
	const versionChecks = () => vi.mocked(execFileSync).mock.calls.filter((c) => c[1]?.[0] === "--version").length;

	beforeEach(() => {
		vi.mocked(execFileSync).mockImplementation((_file, args) => (args?.includes("--is-inside-work-tree") ? "true\n" : ""));
	});

	it("is the one on PATH, by absolute path, when the repository has a git of its own", () => {
		putGit(repo);
		putGit(path.join(repo, "tools"));
		const git = putGit(bin);
		vi.stubEnv("PATH", pathOf("", ".", "tools", repo, path.join(repo, "tools"), bin));
		expect(newPlugin().validateRepo(repo).ok).toBe(true);
		expect(filesRun()).toEqual([git]);
	});

	it("is not one inside another configured repository either", () => {
		const other = path.join(tmp, "other");
		putGit(path.join(other, "bin"));
		const git = putGit(bin);
		vi.stubEnv("PATH", pathOf(path.join(other, "bin"), bin));
		expect(newPlugin([other]).validateRepo(repo).ok).toBe(true);
		expect(filesRun()).toEqual([git]);
	});

	it("is reported as not found when only the repository has one, and is picked up once installed", () => {
		putGit(repo);
		vi.stubEnv("PATH", pathOf("", ".", repo, bin));
		const plugin = newPlugin();
		expect(plugin.validateRepo(repo)).toEqual({ ok: false, error: expect.stringContaining("git was not found") });
		expect(execFileSync).not.toHaveBeenCalled();
		const git = putGit(bin);
		expect(plugin.validateRepo(repo).ok).toBe(true);
		expect(filesRun()).toEqual([git]);
	});

	it("is checked again after it failed, and only once after it worked", () => {
		putGit(bin);
		vi.stubEnv("PATH", bin);
		const plugin = newPlugin();
		vi.mocked(execFileSync).mockImplementationOnce(() => {
			throw new Error("no developer tools were found");
		});
		expect(plugin.validateRepo(repo).ok).toBe(false);
		expect(plugin.validateRepo(repo).ok).toBe(true);
		expect(plugin.validateRepo(repo).ok).toBe(true);
		expect(versionChecks()).toBe(2);
	});
});
