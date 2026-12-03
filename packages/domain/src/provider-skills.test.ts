import { describe, expect, it } from "vitest";
import { checkProviderSkills, skillsForRole, ValidationError, type SkillDefinition } from "./index";

const catalog: SkillDefinition[] = [
  { id: "surgery", name: "Surgery", roles: ["dvm"] },
  { id: "exotics", name: "Exotics", roles: ["dvm", "technician"] },
  { id: "fear_free", name: "Fear Free certified", roles: ["dvm", "technician", "assistant"] },
];

describe("schedule profile skills", () => {
  it("lists only the skills a role may hold", () => {
    expect(skillsForRole(catalog, "technician").map((s) => s.id)).toEqual(["exotics", "fear_free"]);
    expect(skillsForRole(catalog, "csr")).toEqual([]);
  });

  it("keeps catalog order and removes duplicates", () => {
    expect(checkProviderSkills(catalog, "dvm", ["fear_free", "surgery", "surgery"])).toEqual(["surgery", "fear_free"]);
    expect(checkProviderSkills(catalog, "technician", [])).toEqual([]);
  });

  it("refuses unknown skills and skills the role may not hold", () => {
    expect(() => checkProviderSkills(catalog, "technician", ["surgery"])).toThrow("Surgery can't be given to this role.");
    expect(() => checkProviderSkills(catalog, "dvm", ["juggling"])).toThrow(ValidationError);
  });
});
