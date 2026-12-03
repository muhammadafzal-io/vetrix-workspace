// The clinic's team: who has access, with which role at which location.
// Emails live in the registry (platform_users); roles and status here.
import { checkProviderSkills, ForbiddenError, isRoleKey, NotFoundError, RuleViolationError, ValidationError, type RoleKey, type SkillDefinition } from "@vetrix/domain";
import { writeAudit, type Actor } from "./clients";
import type { SqlClient } from "./sql-client";

export interface TeamMember {
  staff_user_id: string;
  platform_user_ref: string;
  display_name: string;
  status: "active" | "invited" | "disabled";
  roles: { location_id: string; location_name: string; role: RoleKey }[];
  is_provider: boolean;
}

export async function listTeam(db: SqlClient): Promise<TeamMember[]> {
  const { rows } = await db.query<TeamMember>(
    `SELECT su.id AS staff_user_id, su.platform_user_ref, su.display_name, su.status,
            coalesce(json_agg(json_build_object('location_id', l.id, 'location_name', l.name, 'role', r.name) ORDER BY l.name)
                     FILTER (WHERE l.id IS NOT NULL), '[]') AS roles,
            EXISTS (SELECT 1 FROM providers p WHERE p.staff_user_id = su.id) AS is_provider
     FROM staff_users su
     LEFT JOIN staff_location_roles slr ON slr.staff_user_id = su.id
     LEFT JOIN locations l ON l.id = slr.location_id
     LEFT JOIN roles r ON r.id = slr.role_id
     GROUP BY su.id ORDER BY su.status = 'disabled', su.display_name`,
  );
  return rows;
}

/** Active owners at a location: never let the last one be removed. */
async function activeOwners(db: SqlClient, locationId: string): Promise<string[]> {
  const { rows } = await db.query<{ id: string }>(
    `SELECT su.id FROM staff_users su JOIN staff_location_roles slr ON slr.staff_user_id = su.id JOIN roles r ON r.id = slr.role_id
     WHERE slr.location_id = $1 AND r.name = 'owner' AND su.status = 'active'`,
    [locationId],
  );
  return rows.map((r) => r.id);
}

/** Gives one role at one location (replacing the person's role there). */
export async function setStaffRole(
  db: SqlClient,
  input: { staffUserId: string; locationId: string; role: string; actor: Actor; selfId: string },
): Promise<void> {
  if (!isRoleKey(input.role)) throw new ValidationError("Choose a role.", { field: "role" });
  if (input.staffUserId === input.selfId) throw new RuleViolationError("team.self", "You can't change your own role. Ask another owner.");
  const staff = await db.query(`SELECT 1 FROM staff_users WHERE id = $1`, [input.staffUserId]);
  if (!staff.rows[0]) throw new NotFoundError("Staff member", input.staffUserId);
  const owners = await activeOwners(db, input.locationId);
  if (input.role !== "owner" && owners.length === 1 && owners[0] === input.staffUserId) {
    throw new RuleViolationError("team.last_owner", "Every location needs at least one owner.");
  }
  const before = await db.query<{ role: string }>(
    `SELECT r.name AS role FROM staff_location_roles slr JOIN roles r ON r.id = slr.role_id WHERE slr.staff_user_id = $1 AND slr.location_id = $2`,
    [input.staffUserId, input.locationId],
  );
  await db.query(`DELETE FROM staff_location_roles WHERE staff_user_id = $1 AND location_id = $2`, [input.staffUserId, input.locationId]);
  await db.query(
    `INSERT INTO staff_location_roles (staff_user_id, location_id, role_id) SELECT $1, $2, id FROM roles WHERE name = $3`,
    [input.staffUserId, input.locationId, input.role],
  );
  await writeAudit(db, {
    locationId: input.locationId, actor: input.actor, action: "staff.role_changed", entityType: "staff_user", entityId: input.staffUserId,
    changes: { role: [before.rows.map((r) => r.role).join(", ") || null, input.role] },
  });
}

/** Turns someone's access off or back on. Disabled people are signed out within a minute. */
export async function setStaffStatus(
  db: SqlClient,
  input: { staffUserId: string; locationId: string; status: "active" | "disabled"; actor: Actor; selfId: string },
): Promise<void> {
  if (input.staffUserId === input.selfId) throw new ForbiddenError("You can't turn off your own access.");
  if (input.status === "disabled") {
    const owners = await activeOwners(db, input.locationId);
    if (owners.length === 1 && owners[0] === input.staffUserId) throw new RuleViolationError("team.last_owner", "Every location needs at least one owner.");
  }
  const { rows } = await db.query<{ status: string }>(`UPDATE staff_users SET status = $2 WHERE id = $1 RETURNING status`, [input.staffUserId, input.status]);
  if (!rows[0]) throw new NotFoundError("Staff member", input.staffUserId);
  await writeAudit(db, {
    locationId: input.locationId, actor: input.actor, action: input.status === "disabled" ? "staff.disabled" : "staff.enabled",
    entityType: "staff_user", entityId: input.staffUserId, changes: { status: input.status },
  });
}

// ---------- Doctors linked to logins (AI scribe phase 2, ADR-T14) ----------
//
// A provider is who appointments are booked against; a staff user is a login.
// Linking them says "this login is Dr. X", which is what lets someone approve
// an AI scribe draft (and makes them the default prescriber).

export interface LocationDoctor {
  id: string;
  name: string;
  staffUserId: string | null;
}

/** The doctors ('dvm' providers) at a location, with the login each is linked to. */
export async function locationDoctors(db: SqlClient, locationId: string): Promise<LocationDoctor[]> {
  const { rows } = await db.query<LocationDoctor>(
    `SELECT id, display_name AS name, staff_user_id AS "staffUserId" FROM providers WHERE location_id = $1 AND role = 'dvm' ORDER BY display_name`,
    [locationId],
  );
  return rows;
}

/** The doctor this login is linked to at this location, or null. */
export async function linkedDoctor(db: SqlClient, locationId: string, staffUserId: string): Promise<{ id: string; name: string } | null> {
  const { rows } = await db.query<{ id: string; name: string }>(
    `SELECT id, display_name AS name FROM providers WHERE location_id = $1 AND staff_user_id = $2 AND role = 'dvm'`,
    [locationId, staffUserId],
  );
  return rows[0] ?? null;
}

/**
 * Links a login to a doctor at this location, or unlinks it (providerId
 * null). A doctor already linked to someone else must be unlinked first, so
 * a link is never moved by mistake. Run in a transaction.
 */
export async function linkDoctor(
  db: SqlClient,
  input: { locationId: string; staffUserId: string; providerId: string | null; actor: Actor },
): Promise<void> {
  const staff = await db.query(`SELECT 1 FROM staff_users WHERE id = $1`, [input.staffUserId]);
  if (!staff.rows[0]) throw new NotFoundError("Staff member", input.staffUserId);
  const before = await linkedDoctor(db, input.locationId, input.staffUserId);
  if (input.providerId) {
    const { rows } = await db.query<{ staff_user_id: string | null; name: string }>(
      `SELECT staff_user_id, display_name AS name FROM providers WHERE id = $1 AND location_id = $2 AND role = 'dvm' FOR UPDATE`,
      [input.providerId, input.locationId],
    );
    const doctor = rows[0];
    if (!doctor) throw new NotFoundError("Doctor", input.providerId);
    if (doctor.staff_user_id && doctor.staff_user_id !== input.staffUserId) {
      throw new RuleViolationError("team.doctor_linked", `${doctor.name} is already linked to another login. Unlink it there first.`);
    }
  }
  if (input.providerId) {
    // The login may already be on the schedule as a non-doctor (one link per login per location).
    const other = await db.query<{ name: string }>(
      `SELECT display_name AS name FROM providers WHERE location_id = $1 AND staff_user_id = $2 AND role <> 'dvm'`,
      [input.locationId, input.staffUserId],
    );
    if (other.rows[0]) throw new RuleViolationError("team.provider_linked", `This login is already on the schedule as ${other.rows[0].name}.`);
  }
  await db.query(`UPDATE providers SET staff_user_id = NULL WHERE location_id = $1 AND staff_user_id = $2 AND role = 'dvm'`, [input.locationId, input.staffUserId]);
  if (input.providerId) {
    await db.query(`UPDATE providers SET staff_user_id = $1 WHERE id = $2 AND location_id = $3`, [input.staffUserId, input.providerId, input.locationId]);
  }
  await writeAudit(db, {
    locationId: input.locationId, actor: input.actor, action: "staff.doctor_linked", entityType: "staff_user", entityId: input.staffUserId,
    changes: { provider_id: [before?.id ?? null, input.providerId] },
  });
}

export interface ScheduleProfile {
  id: string;
  name: string;
  role: string;
  bookable: boolean;
  staffUserId: string | null;
  skills: string[];
}

/** Everyone on the schedule at this location, with their skills (for the Team page). */
export async function scheduleProfiles(db: SqlClient, locationId: string): Promise<ScheduleProfile[]> {
  const { rows } = await db.query<ScheduleProfile>(
    `SELECT p.id, p.display_name AS name, p.role, p.bookable, p.staff_user_id AS "staffUserId",
            coalesce(array_agg(ps.skill_id ORDER BY ps.skill_id) FILTER (WHERE ps.skill_id IS NOT NULL), '{}') AS skills
     FROM providers p LEFT JOIN provider_skills ps ON ps.provider_id = p.id
     WHERE p.location_id = $1
     GROUP BY p.id ORDER BY array_position(ARRAY['dvm','technician','assistant','csr','manager'], p.role), p.display_name`,
    [locationId],
  );
  return rows;
}

/**
 * Replaces a schedule profile's skills. The role decides which skills are
 * allowed (checkProviderSkills, from the pack's catalog). Audited with the
 * old and new lists. Run in a transaction.
 */
export async function setProviderSkills(
  db: SqlClient,
  input: { locationId: string; providerId: string; skills: readonly string[]; catalog: readonly SkillDefinition[]; actor: Actor },
): Promise<string[]> {
  const { rows } = await db.query<{ role: string }>(`SELECT role FROM providers WHERE id = $1 AND location_id = $2 FOR UPDATE`, [input.providerId, input.locationId]);
  const provider = rows[0];
  if (!provider) throw new NotFoundError("Schedule profile", input.providerId);
  const next = checkProviderSkills(input.catalog, provider.role, input.skills);
  const before = (await db.query<{ skill_id: string }>(`SELECT skill_id FROM provider_skills WHERE provider_id = $1 ORDER BY skill_id`, [input.providerId])).rows.map((r) => r.skill_id);
  if (before.length === next.length && [...next].sort().every((s, i) => s === before[i])) return next;
  await db.query(`DELETE FROM provider_skills WHERE provider_id = $1`, [input.providerId]);
  if (next.length > 0) {
    await db.query(`INSERT INTO provider_skills (provider_id, skill_id) SELECT $1, unnest($2::text[])`, [input.providerId, next]);
  }
  await writeAudit(db, {
    locationId: input.locationId, actor: input.actor, action: "provider.skills_changed", entityType: "provider", entityId: input.providerId,
    changes: { skills: [before, next] },
  });
  return next;
}
