import {
  Coverage,
  InsightsAnswer,
  InsightsRequest,
  MethodNumbers,
  Range,
  RouteNumbers,
} from "./api.js";
import { RouteGroup, routeGroups } from "./routes.js";
import { RoutingSetup, SourceClass, SourceMethod } from "./source.js";

/** What the server takes in one request. */
const MAX_CLASSES = 50;
const MAX_PATHS = 300;
const MAX_NAME_LENGTH = 255;

/** One method of the open file, with every name it may be recorded under. */
export interface Target {
  source: SourceClass;
  method: SourceMethod;
  groups: RouteGroup[];
}

export function targetsOf(
  classes: SourceClass[],
  setup: RoutingSetup,
  configuredPrefix: string,
): Target[] {
  return classes.flatMap((source) =>
    source.methods.map((method) => ({
      source,
      method,
      groups: method.routes.length
        ? routeGroups(source, method.routes, setup, configuredPrefix)
        : [],
    })),
  );
}

/**
 * The whole of what leaves the machine for a file: class names, route paths,
 * and the project, application and range picked. Sorted, so that editing a
 * file without adding a class or a route asks nothing new.
 */
export function describeRequest(
  scope: { projectId: string; applicationId?: string; range: Range },
  targets: Target[],
): InsightsRequest | null {
  const names = (values: string[], limit: number) =>
    [...new Set(values)]
      .filter((value) => value.length <= MAX_NAME_LENGTH)
      .slice(0, limit)
      .sort();
  const classes = names(
    targets.map(({ source }) => source.name),
    MAX_CLASSES,
  );
  const paths = names(
    targets.flatMap(({ groups }) =>
      groups.flatMap(({ routes }) => routes.map(({ path }) => path)),
    ),
    MAX_PATHS,
  );
  return classes.length === 0 ? null : { ...scope, classes, paths };
}

/** What is known of one method, or nothing when nothing is. */
export interface MethodInsight {
  target: Target;
  /** Set for a handler with route data; exact, every request counted. */
  routes: RouteNumbers[];
  /** What kept traces saw of the method; read with the coverage. */
  method: MethodNumbers | null;
}

export function matchInsights(
  targets: Target[],
  answer: InsightsAnswer,
): MethodInsight[] {
  const methods = new Map(
    answer.methods.map((row) => [`${row.className}.${row.methodKey}`, row]),
  );
  return targets.flatMap((target) => {
    const method =
      methods.get(`${target.source.name}.${target.method.name}`) ?? null;
    const routes = routesOf(target.groups, answer.routes);
    return method || routes.length ? [{ target, routes, method }] : [];
  });
}

/** The rows of the first group with any: the groups are alternatives. */
function routesOf(groups: RouteGroup[], rows: RouteNumbers[]): RouteNumbers[] {
  for (const { routes } of groups) {
    const matched = rows.filter((row) =>
      routes.some(
        ({ httpMethod, path }) =>
          row.path === path &&
          (httpMethod === "ALL" || row.method === httpMethod),
      ),
    );
    if (matched.length) {
      return matched;
    }
  }
  return [];
}

/** True when the counts are what happened, rather than the least of it. */
export function isExact(answer: {
  coverage: Coverage;
  keepRateChanged: boolean;
}): boolean {
  return answer.coverage.kind === "complete" && !answer.keepRateChanged;
}
