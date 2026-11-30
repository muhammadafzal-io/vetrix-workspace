// Files in the clinic database, inside a transaction that is always rolled
// back. Skipped without the development database URL (CI).
import { describe, expect, it } from "vitest";
import { Pool } from "@neondatabase/serverless";
import { getStoredFile, putStoredFile, removeStoredFile, StoredFileExistsError } from "./stored-files";
import type { SqlClient } from "./sql-client";

const url = process.env.CLINIC_DATABASE_URL_DEV;

async function withRollback(fn: (db: SqlClient) => Promise<void>) {
  const pool = new Pool({ connectionString: url, max: 1 });
  const db = await pool.connect();
  try {
    await db.query("BEGIN");
    await fn(db);
  } finally {
    await db.query("ROLLBACK");
    db.release();
    await pool.end();
  }
}

// Every byte value, so nothing is lost or changed on the way in and out.
const bytes = new Uint8Array(Array.from({ length: 70_000 }, (_, i) => i % 256));
const key = "orgs/test/visit-photos/stored-files-test.jpg";

describe.skipIf(!url)("stored files", { timeout: 60_000 }, () => {
  it("saves and reads back the exact bytes", () =>
    withRollback(async (db) => {
      await putStoredFile(db, { key, bytes, contentType: "image/jpeg" });
      const back = await getStoredFile(db, key);
      expect(back && Buffer.compare(back, Buffer.from(bytes))).toBe(0);
      expect(await getStoredFile(db, `${key}.missing`)).toBeNull();
    }));

  it("never overwrites a file, and removes only to undo an upload", () =>
    withRollback(async (db) => {
      await putStoredFile(db, { key, bytes, contentType: "image/jpeg" });
      await expect(putStoredFile(db, { key, bytes: new Uint8Array([1]), contentType: "image/jpeg" })).rejects.toBeInstanceOf(StoredFileExistsError);
      expect((await getStoredFile(db, key))?.length).toBe(bytes.length);
      await removeStoredFile(db, key);
      expect(await getStoredFile(db, key)).toBeNull();
    }));

  it("refuses empty files and types other than images", () =>
    withRollback(async (db) => {
      await expect(putStoredFile(db, { key, bytes: new Uint8Array(), contentType: "image/jpeg" })).rejects.toThrow(/size/);
      await db.query("SAVEPOINT s");
      await expect(putStoredFile(db, { key, bytes, contentType: "application/pdf" })).rejects.toThrow();
      await db.query("ROLLBACK TO SAVEPOINT s");
    }));
});
