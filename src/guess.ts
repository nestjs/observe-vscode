import { ApplicationEntry, ProjectEntry } from "./api.js";

export interface Choice {
  project: ProjectEntry;
  application: ApplicationEntry;
}

/**
 * The application this workspace is, when its own names say so: `hints` are
 * the agent's `serviceId`, package names and the folder, strongest first. A
 * name that fits two applications settles nothing, and the next is tried.
 */
export function guessApplication(
  projects: ProjectEntry[],
  hints: string[],
): Choice | null {
  const all = projects.flatMap((project) =>
    project.applications.map((application) => ({ project, application })),
  );
  for (const hint of hints.map(normalize).filter(Boolean)) {
    const fitting = all.filter(({ application }) =>
      [application.name, application.displayName ?? ""].some(
        (name) => normalize(name) === hint,
      ),
    );
    if (fitting.length === 1) {
      return fitting[0]!;
    }
  }
  return all.length === 1 ? all[0]! : null;
}

/** `@acme/orders-api`, `Orders API` and `orders_api` are one name. */
const normalize = (name: string) =>
  name
    .replace(/^@[^/]+\//, "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");

/** `serviceId: 'orders-api'` in the agent's options. */
export function serviceIdsIn(text: string): string[] {
  return [...text.matchAll(/\bserviceId\s*:\s*(['"`])([^'"`$]+)\1/g)].map(
    (match) => match[2]!,
  );
}
