/**
 * Everything the core needs from the vault, so the journal code runs without Obsidian (the
 * plugin layer implements it over `app.vault`; tests use an in-memory fake).
 */
export interface VaultAccess {
	exists(path: string): boolean;
	read(path: string): Promise<string>;
	/** Creates the note and any missing parent folders. */
	create(path: string, content: string): Promise<void>;
	modify(path: string, content: string): Promise<void>;
}

/** Creates or overwrites. */
export async function writeNote(vault: VaultAccess, path: string, content: string): Promise<void> {
	if (vault.exists(path)) await vault.modify(path, content);
	else await vault.create(path, content);
}

/**
 * For the notes a command regenerates as a whole (the TODO note, a weekly report): creates the
 * note, or replaces it only when `isOurs` recognises the existing text as an earlier output of
 * that command. A note the user wrote that happens to have the same path is left as it is and
 * the returned promise rejects with the reason.
 */
export async function writeGeneratedNote(vault: VaultAccess, path: string, content: string, isOurs: (existing: string) => boolean): Promise<void> {
	if (!vault.exists(path)) {
		await vault.create(path, content);
		return;
	}
	const existing = await vault.read(path);
	if (existing.trim() && !isOurs(existing)) {
		throw new Error("a note with that name already exists and was not written by Code Companion, so it was left as it is. Rename or move it, or choose another location in settings.");
	}
	await vault.modify(path, content);
}

/** Vault-relative path cleanup: forward slashes, no leading/trailing slashes, no doubles. */
export function cleanPath(p: string): string {
	return p
		.replace(/\\/g, "/")
		.replace(/\/{2,}/g, "/")
		.replace(/^\/+|\/+$/g, "");
}
