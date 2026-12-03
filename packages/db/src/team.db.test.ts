// Linking logins to doctor profiles (AI scribe phase 2), inside a transaction
// that is always rolled back. Skipped without the development database URL.
import { describe, expect, it } from "vitest";
import { Pool } from "@neondatabase/serverless";
import { RuleViolationError } from "@vetrix/domain";
import type { SqlClient } from "./sql-client";
import { linkDoctor, linkedDoctor, locationDoctors, scheduleProfiles, setProviderSkills } from "./team";

const url = process.env.CLINIC_DATABASE_URL_DEV;

async function withRollback(fn: (db: SqlClient, loc: string) => Promise<void>) {
  const pool = new Pool({ connectionString: url, max: 1 });
  const db = await pool.connect();
  try {
    await db.query("BEGIN");
    const loc = (await db.query<{ id: string }>(`SELECT id FROM locations ORDER BY name LIMIT 1`)).rows[0]!.id;
    await fn(db, loc);
  } finally {
    await db.query("ROLLBACK");
    db.release();
    await pool.end();
  }
}

const one = async (db: SqlClient, sql: string, params: unknown[] = []) => (await db.query<{ id: string }>(sql, params)).rows[0]!.id;
const login = (db: SqlClient, name: string) =>
  one(db, `INSERT INTO staff_users (platform_user_ref, display_name) VALUES (gen_random_uuid(), $1) RETURNING id`, [name]);
const provider = (db: SqlClient, loc: string, name: string, role = "dvm") =>
  one(db, `INSERT INTO providers (location_id, display_name, role) VALUES ($1, $2, $3) RETURNING id`, [loc, name, role]);

describe.skipIf(!url)("doctor profiles linked to logins", { timeout: 120_000 }, () => {
  it("links, re-links and unlinks a login, with an audit entry each time", () =>
    withRollback(async (db, loc) => {
      const actor = { type: "staff" as const, id: null };
      const vet = await login(db, "Link Test Vet");
      const a = await provider(db, loc, "Dr. Link A");
      const b = await provider(db, loc, "Dr. Link B");
      expect(await linkedDoctor(db, loc, vet)).toBeNull();

      await linkDoctor(db, { locationId: loc, staffUserId: vet, providerId: a, actor });
      expect(await linkedDoctor(db, loc, vet)).toEqual({ id: a, name: "Dr. Link A" });
      await linkDoctor(db, { locationId: loc, staffUserId: vet, providerId: b, actor });
      expect(await linkedDoctor(db, loc, vet)).toEqual({ id: b, name: "Dr. Link B" });
      expect((await locationDoctors(db, loc)).find((d) => d.id === a)?.staffUserId).toBeNull();
      await linkDoctor(db, { locationId: loc, staffUserId: vet, providerId: null, actor });
      expect(await linkedDoctor(db, loc, vet)).toBeNull();

      const audit = await db.query(`SELECT 1 FROM audit_logs WHERE entity_id = $1 AND action = 'staff.doctor_linked'`, [vet]);
      expect(audit.rows).toHaveLength(3);
    }));

  it("refuses a doctor linked to someone else, a non-doctor profile, and a login already on the schedule", () =>
    withRollback(async (db, loc) => {
      const actor = { type: "staff" as const, id: null };
      const first = await login(db, "Link Test One");
      const second = await login(db, "Link Test Two");
      const doc = await provider(db, loc, "Dr. Link Taken");
      await linkDoctor(db, { locationId: loc, staffUserId: first, providerId: doc, actor });
      await expect(linkDoctor(db, { locationId: loc, staffUserId: second, providerId: doc, actor })).rejects.toThrow(/already linked/);

      const tech = await provider(db, loc, "Tech Link", "technician");
      await expect(linkDoctor(db, { locationId: loc, staffUserId: second, providerId: tech, actor })).rejects.toThrow(/not found/i);

      await db.query(`UPDATE providers SET staff_user_id = $1 WHERE id = $2`, [second, tech]);
      const doc2 = await provider(db, loc, "Dr. Link Free");
      await expect(linkDoctor(db, { locationId: loc, staffUserId: second, providerId: doc2, actor })).rejects.toBeInstanceOf(RuleViolationError);
      // The technician link is untouched.
      expect((await db.query(`SELECT staff_user_id FROM providers WHERE id = $1`, [tech])).rows[0]).toEqual({ staff_user_id: second });
    }));

  it("lets the database refuse two doctor links for one login (migration 020)", () =>
    withRollback(async (db, loc) => {
      const vet = await login(db, "Link Test Index");
      const a = await provider(db, loc, "Dr. Index A");
      const b = await provider(db, loc, "Dr. Index B");
      await db.query(`UPDATE providers SET staff_user_id = $1 WHERE id = $2`, [vet, a]);
      await expect(db.query(`UPDATE providers SET staff_user_id = $1 WHERE id = $2`, [vet, b])).rejects.toThrow(/providers_location_staff_user_key/);
    }));

  it("replaces a profile's skills within its role, with an audit entry", () =>
    withRollback(async (db, loc) => {
      const actor = { type: "staff" as const, id: null };
      const catalog = [
        { id: "surgery", name: "Surgery", roles: ["dvm"] },
        { id: "exotics", name: "Exotics", roles: ["dvm", "technician"] },
        { id: "fear_free", name: "Fear Free certified", roles: ["dvm", "technician", "assistant"] },
      ];
      const tech = await provider(db, loc, "Tech Skills", "technician");
      expect(await setProviderSkills(db, { locationId: loc, providerId: tech, skills: ["fear_free", "exotics"], catalog, actor })).toEqual(["exotics", "fear_free"]);
      expect((await scheduleProfiles(db, loc)).find((p) => p.id === tech)?.skills).toEqual(["exotics", "fear_free"]);
      await expect(setProviderSkills(db, { locationId: loc, providerId: tech, skills: ["surgery"], catalog, actor })).rejects.toThrow(/can't be given/);
      // Saving the same list again writes nothing new.
      await setProviderSkills(db, { locationId: loc, providerId: tech, skills: ["exotics", "fear_free"], catalog, actor });
      await setProviderSkills(db, { locationId: loc, providerId: tech, skills: [], catalog, actor });
      expect((await scheduleProfiles(db, loc)).find((p) => p.id === tech)?.skills).toEqual([]);
      const audit = await db.query(`SELECT 1 FROM audit_logs WHERE entity_id = $1 AND action = 'provider.skills_changed'`, [tech]);
      expect(audit.rows).toHaveLength(2);
    }));
});
