import { existsSync, readFileSync } from "node:fs";
import { relative } from "node:path";
import type { Config } from "./config.ts";
import { parseFrontmatter } from "./registry.ts";
import { formatZodIssues, teamSchema, type TeamData } from "./schema.ts";

export type Person = TeamData["people"][number];

export interface Team {
  people: Person[];
  /** Problems with the team file itself; empty when it loaded. */
  errors: string[];
}

/** Loads the team file named in the config, or undefined when the config names none. */
export function loadTeam(config: Config): Team | undefined {
  if (!config.team) return undefined;
  const shown = relative(config.root, config.team);
  if (!existsSync(config.team)) return { people: [], errors: [`team file not found: ${shown}`] };
  let parsed: ReturnType<typeof parseFrontmatter>;
  try {
    parsed = parseFrontmatter(readFileSync(config.team, "utf8"));
  } catch {
    return { people: [], errors: [`${shown}: frontmatter is not valid YAML`] };
  }
  if (!parsed) return { people: [], errors: [`${shown}: no frontmatter with a people list`] };
  const result = teamSchema.safeParse(parsed.data);
  if (!result.success) return { people: [], errors: formatZodIssues(result.error).map((m) => `${shown}: ${m}`) };
  const errors: string[] = [];
  const seen = new Set<string>();
  for (const person of result.data.people) {
    if (seen.has(person.handle)) errors.push(`${shown}: duplicate handle ${person.handle}`);
    seen.add(person.handle);
  }
  return { people: result.data.people, errors };
}

/** An owner for people to read: a role comes with the people who hold it, when there is a team file. */
export function showOwner(owner: string, team: Team | undefined): string {
  const people = team && owner.startsWith("role:") ? resolveOwner(owner, team) : [];
  return people.length > 0 ? `${owner} (${people.map((p) => p.handle).join(", ")})` : owner;
}

/**
 * The people an owner names: `<handle>` is that person, `role:<role>` everyone with the role.
 * Empty when nobody matches.
 */
export function resolveOwner(owner: string, team: Team): Person[] {
  if (owner.startsWith("role:")) {
    const role = owner.slice("role:".length);
    return team.people.filter((p) => p.roles.includes(role));
  }
  return team.people.filter((p) => p.handle === owner);
}
