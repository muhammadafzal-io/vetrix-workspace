// Skills on a schedule profile (provider): which ones a role may hold, and
// checking a clinic's choice. The catalog comes from the pack
// (resources.json "skills"), passed in so this stays pure. Booking reads the
// saved skills (findSlots / staffGap): "exotics" for rabbits, birds,
// reptiles and other; a service's required_skills for the rest.
import { ValidationError } from "./errors";

export interface SkillDefinition {
  id: string;
  name: string;
  /** Provider roles that may hold it (pack resources.json). */
  roles: string[];
  notes?: string;
}

/** The skills this role may hold, in catalog order. */
export function skillsForRole(catalog: readonly SkillDefinition[], role: string): SkillDefinition[] {
  return catalog.filter((s) => s.roles.includes(role));
}

/**
 * The skills to save for a profile with this role: duplicates removed,
 * catalog order. Refuses a skill the pack doesn't know or the role may not
 * hold (e.g. surgery on a technician), rather than silently dropping it.
 */
export function checkProviderSkills(catalog: readonly SkillDefinition[], role: string, chosen: readonly string[]): string[] {
  const wanted = new Set(chosen);
  for (const id of wanted) {
    const skill = catalog.find((s) => s.id === id);
    if (!skill) throw new ValidationError("That skill isn't one Vetrix knows.", { field: "skill" });
    if (!skill.roles.includes(role)) throw new ValidationError(`${skill.name} can't be given to this role.`, { field: "skill" });
  }
  return catalog.filter((s) => wanted.has(s.id)).map((s) => s.id);
}
