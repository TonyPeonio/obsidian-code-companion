import { describe, expect, it } from "vitest";
import { isTodoNote, renderTodoNote } from "../src/core/todos";
import { writeGeneratedNote, writeNote } from "../src/core/vault";
import { isWeeklyReport, renderWeeklyReport } from "../src/core/weekly";
import { isoWeekDates } from "../src/core/dates";
import { FakeVault } from "./fakes";

const MINE = "# TODOs\n\n- [ ] call the registrar\n- [ ] renew the lease\n";
const scan = (n: number) => renderTodoNote([{ name: "proj", path: "/dev/proj", hits: [], filesScanned: n }], "vscode", { generatedOn: "2026-11-07" });
const WEEK = { year: 2026, week: 45 };
const report = () => renderWeeklyReport(WEEK, isoWeekDates(WEEK), [{ name: "proj", commits: [] }], { generatedOn: "2026-11-08" });

describe("writeGeneratedNote", () => {
	it("is needed because writeNote, which the scan and the report used, replaces whatever is at the path", async () => {
		const vault = new FakeVault({ "Code/TODOs.md": MINE });
		await writeNote(vault, "Code/TODOs.md", scan(3));
		expect(await vault.read("Code/TODOs.md")).not.toContain("call the registrar");
	});

	it("leaves a note alone that the TODO scan did not write, and says why", async () => {
		const vault = new FakeVault({ "Code/TODOs.md": MINE });
		await expect(writeGeneratedNote(vault, "Code/TODOs.md", scan(3), isTodoNote)).rejects.toThrow(/already exists and was not written by Code Companion/);
		expect(await vault.read("Code/TODOs.md")).toBe(MINE);
	});

	it("rewrites its own earlier output, fills an empty note, and creates a missing one", async () => {
		const vault = new FakeVault({ "Code/TODOs.md": scan(3), "Code/Empty.md": "\n" });
		await writeGeneratedNote(vault, "Code/TODOs.md", scan(4), isTodoNote);
		expect(await vault.read("Code/TODOs.md")).toBe(scan(4));
		await writeGeneratedNote(vault, "Code/Empty.md", scan(4), isTodoNote);
		expect(await vault.read("Code/Empty.md")).toBe(scan(4));
		await writeGeneratedNote(vault, "Code/New.md", scan(4), isTodoNote);
		expect(await vault.read("Code/New.md")).toBe(scan(4));
	});

	it("does the same for the weekly report", async () => {
		const path = "Reports/Code week 2026-W45.md";
		const own = "# Code week 2026-W45\n\nMy own notes on the week, written by hand.\n";
		const vault = new FakeVault({ [path]: own });
		await expect(writeGeneratedNote(vault, path, report(), isWeeklyReport)).rejects.toThrow(/was not written by Code Companion/);
		expect(await vault.read(path)).toBe(own);
		vault.files.set(path, report().replace("No commits this week.", "Old."));
		await writeGeneratedNote(vault, path, report(), isWeeklyReport);
		expect(await vault.read(path)).toBe(report());
		expect(isWeeklyReport(report())).toBe(true);
		expect(isTodoNote(scan(0))).toBe(true);
	});
});
