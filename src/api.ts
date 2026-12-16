/**
 * The Observe API as the extension uses it. Every request the extension
 * makes to it, sign-in aside, is one of the three methods of `ObserveApi`.
 */

export type Range = "1h" | "1d" | "7d";

export interface ApplicationEntry {
  id: string;
  name: string;
  displayName: string | null;
}

export interface ProjectEntry {
  id: string;
  publicId: string;
  name: string;
  applications: ApplicationEntry[];
}

export interface ProjectsAnswer {
  dashboardUrl: string;
  projects: ProjectEntry[];
  notIncluded: number;
}

export interface Coverage {
  kind: "complete" | "sampled" | "notable-only" | "errors-only";
  keepRate: number | null;
}

export interface MethodNumbers {
  className: string;
  methodKey: string;
  calls: number;
  avgMs: number;
  maxMs: number;
  ownMs: number;
  errors: number;
}

export interface RouteNumbers {
  method: string | null;
  path: string;
  requests: number;
  p50Ms: number | null;
  p95Ms: number | null;
  clientErrors: number;
  serverErrors: number;
}

export interface InsightsAnswer {
  window: { from: string; to: string; minutes: number; clampedByPlan: boolean };
  coverage: Coverage;
  keepRateChanged: boolean;
  methods: MethodNumbers[];
  routes: RouteNumbers[];
}

export interface InsightsRequest {
  projectId: string;
  applicationId?: string;
  range: Range;
  classes: string[];
  paths: string[];
}

export interface DetailsRequest {
  projectId: string;
  applicationId?: string;
  range: Range;
  className: string;
  methodKey: string;
  route?: { method?: string; path: string };
}

export interface DetailsAnswer {
  previousP95Ms: number | null;
  errors: Array<{
    fingerprint: string;
    name: string | null;
    message: string | null;
    lastSeenAt: string;
  }>;
  slowestQuery: {
    statement: string;
    system: string;
    durationMs: number;
    requestId: string;
    requestDurationMs: number;
    at: string;
    amongRequests: number;
  } | null;
  unread: string[];
}

/** Why an answer did not come, in the terms the extension acts on. */
export type FailureKind =
  /** The token is gone, revoked or expired: sign in again. */
  | "signed-out"
  /** The plan behind the project does not include the extension. */
  | "not-included"
  /** Not a member any more, or the project or application is gone. */
  | "no-access"
  /** No network, a timeout, or a server that is busy or down. */
  | "unreachable";

export class ApiFailure extends Error {
  constructor(
    readonly kind: FailureKind,
    message: string,
  ) {
    super(message);
  }
}

const TIMEOUT_MS = 10_000;

export class ObserveApi {
  constructor(
    private readonly apiUrl: string,
    private readonly token: string,
    private readonly fetcher: typeof fetch = fetch,
  ) {}

  projects(): Promise<ProjectsAnswer> {
    return this.call("GET", "/editor/projects");
  }

  insights(request: InsightsRequest): Promise<InsightsAnswer> {
    return this.call("POST", "/editor/insights", request);
  }

  methodDetails(request: DetailsRequest): Promise<DetailsAnswer> {
    return this.call("POST", "/editor/method-details", request);
  }

  private async call<T>(
    method: "GET" | "POST",
    path: string,
    body?: object,
  ): Promise<T> {
    let response: Response;
    try {
      response = await this.fetcher(`${this.apiUrl}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${this.token}`,
          ...(body ? { "Content-Type": "application/json" } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
        // The token goes to the configured server and nowhere it points to.
        redirect: "error",
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (response.ok) {
        return (await response.json()) as T;
      }
    } catch {
      throw new ApiFailure("unreachable", "NestJS Observe cannot be reached.");
    }
    throw await failureOf(response);
  }
}

async function failureOf(response: Response): Promise<ApiFailure> {
  const body = (await response.json().catch(() => null)) as {
    code?: unknown;
    feature?: unknown;
  } | null;
  switch (response.status) {
    case 401:
      return new ApiFailure("signed-out", "Your sign-in has expired.");
    case 403:
      return body?.feature
        ? new ApiFailure(
            "not-included",
            "This project's plan does not include the editor extension.",
          )
        : new ApiFailure("no-access", "You have no access to this project.");
    case 404:
      return new ApiFailure(
        "no-access",
        "The project or application is not there any more.",
      );
    default:
      return new ApiFailure(
        "unreachable",
        `NestJS Observe answered with an error (${response.status}).`,
      );
  }
}
