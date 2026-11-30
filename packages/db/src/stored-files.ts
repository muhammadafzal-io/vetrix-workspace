// Private files in the clinic database (stored_files, migration 018). Used by
// the web app's "postgres" file store for visit photos. A file is written once
// and never overwritten; reads go through a permission-checked route.
import type { SqlClient } from "./sql-client";

/** The largest file kept (matches the table check and visit_photos.byte_size). */
export const STORED_FILE_MAX_BYTES = 10 * 1024 * 1024;

export class StoredFileExistsError extends Error {
  constructor(readonly key: string) {
    super("A file with this key already exists");
    this.name = "StoredFileExistsError";
  }
}

/** Saves a new file. Refuses to replace an existing one (throws StoredFileExistsError). */
export async function putStoredFile(db: SqlClient, input: { key: string; bytes: Uint8Array; contentType: string }): Promise<void> {
  if (input.bytes.length === 0 || input.bytes.length > STORED_FILE_MAX_BYTES) throw new Error("File size is out of range");
  const { rows } = await db.query<{ key: string }>(
    `INSERT INTO stored_files (key, content_type, byte_size, bytes) VALUES ($1, $2, $3, $4)
     ON CONFLICT (key) DO NOTHING RETURNING key`,
    [input.key, input.contentType, input.bytes.length, Buffer.from(input.bytes.buffer, input.bytes.byteOffset, input.bytes.length)],
  );
  if (rows.length === 0) throw new StoredFileExistsError(input.key);
}

/** The file's bytes, or null when there is no such file. */
export async function getStoredFile(db: SqlClient, key: string): Promise<Buffer | null> {
  const { rows } = await db.query<{ bytes: Buffer }>(`SELECT bytes FROM stored_files WHERE key = $1`, [key]);
  return rows[0]?.bytes ?? null;
}

/** Used only to undo an upload whose visit_photos row was not saved. */
export async function removeStoredFile(db: SqlClient, key: string): Promise<void> {
  await db.query(`DELETE FROM stored_files WHERE key = $1`, [key]);
}
