// The block "Log today's work" writes under the daily note's code heading, and how it is placed.

import { formatDate, formatDelta, localDay, plural, shortDate } from "./dates";
import { isDirty, sortByDate, sumStats, type Commit, type WorkingTree } from "./git";
import { commitUrl } from "./remotes";
import { cleanPath } from "./vault";

export const START_MARKER = "<!-- code-companion:start -->";
export const END_MARKER = "<!-- code-companion:end -->";

export interface RepoDay {
	name: string;
	/** Already filtered to the user's commits inside the window. */
	commits: Commit[];
	workingTree?: WorkingTree;
	remoteUrl?: string;
	/** Set when git failed for this repository; shown instead of commits. */
	error?: string;
	/** With `error`: the lines an earlier run wrote for this repository, written again as they were. */
	kept?: string[];
}

/** Under kept lines, so it is clear they were not read from git on this run. */
const KEPT_NOTE = "  - git failed on the last run, so the lines above are from an earlier run: ";

/** Up to `max` repo-relative paths, then `+N more`. */
export function abbreviateFiles(paths: string[], max = 5): string {
	if (paths.length <= max) return paths.join(", ");
	return `${paths.slice(0, max).join(", ")}, +${paths.length - max} more`;
}

/** One commit line; the date is shown when the commit is not from `today`. */
export function renderCommitLine(c: Commit, remoteUrl: string | undefined, today: string, indent = "  "): string {
	const day = localDay(c.date);
	const when = day !== today ? ` (${shortDate(day)})` : "";
	const subject = c.subject.replace(/\s+/g, " ").trim() || "(no subject)";
	const files = c.files.length ? ` (${abbreviateFiles(c.files.map((f) => f.path))})` : c.isMerge ? " (merge)" : "";
	const url = commitUrl(remoteUrl, c.hash);
	const link = url ? ` — [open](${url})` : "";
	return `${indent}- \`${c.short}\`${when} ${subject}${files}${link}`;
}

export function renderWorkingTreeLine(wt: WorkingTree, indent = "  "): string {
	const parts = [`${plural(wt.files, "file")} changed`, formatDelta(wt.added, wt.deleted)];
	if (wt.untracked) parts.push(`${plural(wt.untracked, "untracked file")}`);
	return `${indent}- working tree: ${parts.join(", ")} (not committed)`;
}

/** The whole block, markers included, one sub-list per repository. */
export function renderDailyBlock(repos: RepoDay[], today: string): string {
	const lines: string[] = [START_MARKER];
	if (repos.length === 0) lines.push("- No repositories configured. Add one in Code Companion's settings.");
	for (const r of repos) {
		if (r.error) {
			if (r.kept?.length) lines.push(...r.kept, `${KEPT_NOTE}${r.error}`);
			else lines.push(`- **${r.name}** · git failed: ${r.error}`);
			continue;
		}
		const commits = sortByDate(r.commits);
		const dirty = r.workingTree && isDirty(r.workingTree);
		if (commits.length === 0) {
			lines.push(`- **${r.name}** · no commits`);
		} else {
			const s = sumStats(commits);
			lines.push(`- **${r.name}** · ${plural(s.commits, "commit")} · ${formatDelta(s.added, s.deleted)} · ${plural(s.files, "file")}`);
			for (const c of commits) lines.push(renderCommitLine(c, r.remoteUrl, today));
		}
		if (dirty && r.workingTree) lines.push(renderWorkingTreeLine(r.workingTree));
	}
	lines.push(END_MARKER);
	return lines.join("\n");
}

/** A block's lines per repository: the `- **name** · …` line and the indented lines under it. */
function blockSections(inner: string): string[][] {
	const sections: string[][] = [];
	let current: string[] | undefined;
	for (const line of inner.split("\n")) {
		if (line.startsWith("- **")) {
			current = [line];
			sections.push(current);
		} else if (current && /^\s+\S/.test(line)) current.push(line);
		else current = undefined;
	}
	return sections;
}

/**
 * When git fails for a repository on a re-run (an unplugged drive, a timeout), the commit lines
 * the block already holds for it are kept instead of being replaced by the failure alone. The
 * earlier run moved the bookmark past those commits, so no later day would write them again.
 * `previousInner` is the block as it is in the note now (`existingBlock`).
 */
export function keepFailedSections(repos: RepoDay[], previousInner: string | undefined): RepoDay[] {
	if (previousInner === undefined || !repos.some((r) => r.error)) return repos;
	const sections = blockSections(previousInner);
	const seen = new Map<string, number>();
	return repos.map((r) => {
		// Repositories with the same name are told apart by their order in the block.
		const nth = seen.get(r.name) ?? 0;
		seen.set(r.name, nth + 1);
		if (!r.error) return r;
		const prefix = `- **${r.name}** · `;
		const section = sections.filter((s) => s[0].startsWith(prefix))[nth];
		const kept = section?.filter((line) => !line.startsWith(KEPT_NOTE));
		// Only commit lines are worth keeping; "no commits" or an earlier failure gives way to this one.
		return kept?.some((line) => line.startsWith("  - `")) ? { ...r, kept } : r;
	});
}

/** The daily note with today's block written into it: what "Log today's work" saves. */
export function updateDailyNote(content: string, heading: string, repos: RepoDay[], today: string): string {
	return upsertBlock(content, heading, renderDailyBlock(keepFailedSections(repos, existingBlock(content)), today));
}

function escapeRegExp(s: string): string {
	return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * For each line, true when it is not ordinary note text: the properties at the top of the note,
 * or a fenced code block (fence lines included). A marker or a heading on such a line is
 * something the user wrote about, not the block or the section.
 *
 * A fence that is never closed is not counted: everything after it would be literal, the block
 * written at the end of the note included, so every run would add one more block. Those lines
 * are read as ordinary text, which is what 0.1.0 did with them.
 */
function literalLines(lines: string[]): boolean[] {
	const literal = lines.map(() => false);
	let i = 0;
	if (lines[0] === "---") {
		const close = lines.indexOf("---", 1);
		if (close > 0) {
			for (let k = 0; k <= close; k++) literal[k] = true;
			i = close + 1;
		}
	}
	let fence: { char: string; length: number; at: number } | null = null;
	for (; i < lines.length; i++) {
		const m = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(lines[i]);
		if (fence) {
			literal[i] = true;
			if (m && m[1].charAt(0) === fence.char && m[1].length >= fence.length && !m[2].trim()) fence = null;
		} else if (m && !(m[1].charAt(0) === "`" && m[2].includes("`"))) {
			literal[i] = true;
			fence = { char: m[1].charAt(0), length: m[1].length, at: i };
		}
	}
	if (fence) for (let k = fence.at; k < lines.length; k++) literal[k] = false;
	return literal;
}

/**
 * The lines of the block: an end marker on a line of its own, and the nearest start marker on
 * a line of its own above it. A marker inside a sentence, in a code fence, or without its
 * partner is not a block, so nothing between stray markers is ever replaced.
 */
function findBlock(lines: string[]): { start: number; end: number } | undefined {
	const literal = literalLines(lines);
	let start = -1;
	for (let i = 0; i < lines.length; i++) {
		if (literal[i]) continue;
		const line = lines[i].trim();
		if (line === START_MARKER) start = i;
		else if (line === END_MARKER && start >= 0) return { start, end: i };
	}
	return undefined;
}

/**
 * Replaces the marked block when one exists, otherwise inserts a fresh block under `heading`
 * (adding the heading at the end when the note has none). Never duplicates. Everything outside
 * the block is kept as it was, line endings included.
 */
export function upsertBlock(content: string, heading: string, block: string): string {
	const crlf = content.includes("\r\n");
	const out = upsertBlockLf(content.replace(/\r\n/g, "\n"), heading, block);
	return crlf ? out.replace(/\n/g, "\r\n") : out;
}

function upsertBlockLf(text: string, heading: string, block: string): string {
	const lines = text.split("\n");
	const found = findBlock(lines);
	if (found) return [...lines.slice(0, found.start), block, ...lines.slice(found.end + 1)].join("\n");
	const headingRe = new RegExp(`^${escapeRegExp(heading.trim())}[ \\t]*$`, "i");
	const literal = literalLines(lines);
	const at = lines.findIndex((line, i) => !literal[i] && headingRe.test(line));
	if (at >= 0) {
		const rest = lines
			.slice(at + 1)
			.join("\n")
			.replace(/^\n+/, "");
		const sep = rest.length ? "\n\n" : "\n";
		return `${lines.slice(0, at + 1).join("\n")}\n\n${block}${sep}${rest}`;
	}
	const body = text.replace(/\s+$/, "");
	return `${body ? `${body}\n\n` : ""}${heading.trim()}\n\n${block}\n`;
}

/** The current block's inner lines (without markers), or undefined when the note has none. */
export function existingBlock(content: string): string | undefined {
	const lines = content.replace(/\r\n/g, "\n").split("\n");
	const found = findBlock(lines);
	return found ? lines.slice(found.start + 1, found.end).join("\n") : undefined;
}

// ---------------------------------------------------------------- daily note

/** `Daily/2026-11-07.md` from the folder and the format (which may itself contain `/`). */
export function dailyNotePath(folder: string, format: string, date: string): string {
	const name = formatDate(date, format.trim() || "YYYY-MM-DD");
	return `${cleanPath(`${cleanPath(folder)}/${name}`)}.md`;
}

/** A new daily note when no template is set: a title and the code heading. */
export function minimalDailyBody(date: string, heading: string): string {
	return `# ${date}\n\n${heading.trim()}\n`;
}

/** `{{date}}`, `{{date:FORMAT}}`, `{{title}}` and `{{time}}` as the core Templates plugin reads them. */
export function applyTemplate(template: string, date: string, title: string, now: Date = new Date()): string {
	const time = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
	return template
		.replace(/\{\{\s*date\s*:\s*([^}]+?)\s*\}\}/g, (_, fmt: string) => formatDate(date, fmt))
		.replace(/\{\{\s*date\s*\}\}/g, date)
		.replace(/\{\{\s*title\s*\}\}/g, title)
		.replace(/\{\{\s*time\s*\}\}/g, time);
}

/** The heading text without its `#`s, for `note#heading` links. */
export function headingText(heading: string): string {
	return heading.replace(/^#+\s*/, "").trim();
}
