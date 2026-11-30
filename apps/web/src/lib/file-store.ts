// Private file storage for visit photos. Files are never public: they are
// read back only through a route that checks the person's permission
// (app/api/visit-photos/[id]/route.ts). Three drivers behind one interface:
//   postgres: the clinic's own Neon database, table stored_files (the default
//             in every environment, decided 30 Nov 2026)
//   local:    apps/web/.storage on this machine (development; gitignored)
//   gcs:      a private Google Cloud Storage bucket
// Each organization has its own database, so the store is asked for with the
// database to use: fileStore(shell.clinic), or a transaction, so the file and
// its visit_photos row are saved (or rolled back) together.
import "server-only";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { getStoredFile, putStoredFile, removeStoredFile, type SqlClient } from "@vetrix/db/runtime";
import { getEnv } from "./env";

export interface FileStore {
  readonly driver: "postgres" | "local" | "gcs";
  put(key: string, bytes: Buffer, contentType: string): Promise<void>;
  /** null when the file is missing. */
  get(key: string): Promise<Buffer | null>;
  /** Used only to undo an upload whose database row was not saved. */
  remove(key: string): Promise<void>;
}

/** Keys come from visitPhotoKeys (ids only); this refuses anything else. */
function checkKey(key: string): string {
  if (!/^[a-z0-9][a-z0-9/_-]*\.[a-z0-9]+$/i.test(key) || key.includes("..") || key.includes("//")) {
    throw new Error("Bad storage key");
  }
  return key;
}

/** Exported for tests; the app uses fileStore(). */
export function localFileStore(root = path.resolve(process.cwd(), ".storage")): FileStore {
  const full = (key: string) => {
    const p = path.resolve(root, checkKey(key));
    if (!p.startsWith(root + path.sep)) throw new Error("Bad storage key");
    return p;
  };
  return {
    driver: "local",
    async put(key, bytes) {
      const p = full(key);
      await mkdir(path.dirname(p), { recursive: true });
      await writeFile(p, bytes, { flag: "wx" });
    },
    async get(key) {
      try {
        return await readFile(full(key));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
        throw error;
      }
    },
    async remove(key) {
      await rm(full(key), { force: true });
    },
  };
}

async function gcsStore(bucketName: string, credentialsBase64: string | undefined): Promise<FileStore> {
  const { Storage } = await import("@google-cloud/storage");
  const storage = new Storage(
    credentialsBase64 ? { credentials: JSON.parse(Buffer.from(credentialsBase64, "base64").toString("utf8")) } : {},
  );
  const bucket = storage.bucket(bucketName);
  return {
    driver: "gcs",
    async put(key, bytes, contentType) {
      // ifGenerationMatch 0: never overwrite an existing file.
      await bucket.file(checkKey(key)).save(bytes, { contentType, resumable: false, preconditionOpts: { ifGenerationMatch: 0 } });
    },
    async get(key) {
      try {
        const [bytes] = await bucket.file(checkKey(key)).download();
        return bytes;
      } catch (error) {
        if ((error as { code?: number }).code === 404) return null;
        throw error;
      }
    },
    async remove(key) {
      await bucket.file(checkKey(key)).delete({ ignoreNotFound: true });
    },
  };
}

/** Exported for tests; the app uses fileStore(db). */
export function postgresFileStore(db: SqlClient): FileStore {
  return {
    driver: "postgres",
    put: (key, bytes, contentType) => putStoredFile(db, { key: checkKey(key), bytes, contentType }),
    get: (key) => getStoredFile(db, checkKey(key)),
    remove: (key) => removeStoredFile(db, checkKey(key)),
  };
}

let cachedGcs: Promise<FileStore> | undefined;

/**
 * The configured store, for this clinic's database (a pool or a transaction).
 * Only the postgres driver uses `db`; local and gcs ignore it.
 */
export async function fileStore(db: SqlClient): Promise<FileStore> {
  const env = getEnv();
  const driver = env.FILE_STORAGE ?? "postgres";
  if (driver === "postgres") return postgresFileStore(db);
  if (driver === "local") return localFileStore();
  cachedGcs ??= gcsStore(env.GCS_BUCKET!, env.GCS_CREDENTIALS_BASE64);
  cachedGcs.catch(() => (cachedGcs = undefined));
  return cachedGcs;
}
