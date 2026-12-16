import { InsightsAnswer, MethodNumbers, RouteNumbers } from "../src/api.js";
import { RoutingSetup } from "../src/source.js";

export const NO_SETUP: RoutingSetup = { globalPrefix: null, versioning: null };

export const answerOf = (
  overrides: Partial<InsightsAnswer>,
): InsightsAnswer => ({
  window: { from: "", to: "", minutes: 24 * 60, clampedByPlan: false },
  coverage: { kind: "complete", keepRate: null },
  keepRateChanged: false,
  methods: [],
  routes: [],
  ...overrides,
});

export const methodRow = (
  overrides: Partial<MethodNumbers>,
): MethodNumbers => ({
  className: "OrdersService",
  methodKey: "create",
  calls: 100_800,
  avgMs: 64,
  maxMs: 900,
  ownMs: 4,
  errors: 0,
  ...overrides,
});

export const routeRow = (overrides: Partial<RouteNumbers>): RouteNumbers => ({
  method: "GET",
  path: "/orders",
  requests: 100_800,
  p50Ms: 41,
  p95Ms: 180,
  clientErrors: 0,
  serverErrors: 0,
  ...overrides,
});
