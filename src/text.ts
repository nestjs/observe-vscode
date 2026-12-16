import { DetailsAnswer, InsightsAnswer, Range } from "./api.js";
import { isExact, MethodInsight } from "./insights.js";

const RANGE_LABELS: Record<Range, string> = {
  "1h": "1 h",
  "1d": "24 h",
  "7d": "7 days",
};

export const rangeLabel = (range: Range) => RANGE_LABELS[range];

/** `4.2k`, `310`, `1.3M`: three figures at most. */
export function count(value: number): string {
  for (const [size, unit] of [
    [1e9, "B"],
    [1e6, "M"],
    [1e3, "k"],
  ] as const) {
    // From the point where rounding would carry into the unit: 999.6 -> 1k.
    if (value >= size * 0.9995) {
      return `${figures(value / size)}${unit}`;
    }
  }
  return value >= 10 ? String(Math.round(value)) : figures(value);
}

const figures = (value: number) =>
  String(Number(value >= 99.95 ? value.toFixed(0) : value.toFixed(1)));

export function duration(ms: number): string {
  if (ms >= 59_950) {
    return `${figures(ms / 60_000)} min`;
  }
  if (ms >= 999.5) {
    return `${Number((ms / 1000).toFixed(ms >= 9_950 ? 0 : 1))} s`;
  }
  if (ms >= 9.95) {
    return `${Math.round(ms)} ms`;
  }
  return ms < 0.05 ? "under 0.1 ms" : `${Number(ms.toFixed(1))} ms`;
}

const plural = (value: number, one: string) =>
  `${count(value)} ${one}${value === 1 ? "" : "s"}`;

/**
 * Traffic as a rate, or as a count where a rate would read as a fraction of
 * a call.
 */
function traffic(
  total: number,
  noun: "request" | "call",
  answer: InsightsAnswer,
  range: Range,
): string {
  const perHour = (total * 60) / answer.window.minutes;
  return range === "1h" || !(perHour >= 1)
    ? `${plural(total, noun)} in ${windowLabel(answer, range)}`
    : `${count(perHour)} ${noun}s/h`;
}

/** The range asked for, or what the plan leaves of it. */
export function windowLabel(answer: InsightsAnswer, range: Range): string {
  if (!answer.window.clampedByPlan) {
    return rangeLabel(range);
  }
  const hours = answer.window.minutes / 60;
  return hours < 48
    ? `${Math.round(hours)} h`
    : `${Math.round(hours / 24)} days`;
}

export function coverageLabel(answer: InsightsAnswer): string | null {
  const { coverage } = answer;
  if (answer.keepRateChanged) {
    return "sampling changed";
  }
  switch (coverage.kind) {
    case "complete":
      return null;
    case "sampled":
      return `sampled ${percent(coverage.keepRate ?? 0)}`;
    case "notable-only":
    case "errors-only":
      return "partial data";
  }
}

const percent = (rate: number) => `${Number((rate * 100).toFixed(1))}%`;

const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);

/**
 * A quantile over several routes of one handler. The routes' own cannot be
 * merged here, but the handler's lies between the lowest and the highest.
 */
function quantile(
  insight: MethodInsight,
  key: "p50Ms" | "p95Ms",
): string | null {
  const values = insight.routes.flatMap((route) =>
    route[key] === null ? [] : [route[key]],
  );
  if (!values.length) {
    return null;
  }
  const low = duration(Math.min(...values));
  const high = duration(Math.max(...values));
  return low === high ? high : `${low} to ${high}`;
}

/** The line above a method. Never called for a method without data. */
export function lensText(
  insight: MethodInsight,
  answer: InsightsAnswer,
  range: Range,
): string {
  const inWindow = `in ${windowLabel(answer, range)}`;
  if (insight.routes.length) {
    const serverErrors = sum(insight.routes.map((route) => route.serverErrors));
    const p95 = quantile(insight, "p95Ms");
    return [
      traffic(
        sum(insight.routes.map((route) => route.requests)),
        "request",
        answer,
        range,
      ),
      p95 && `p95 ${p95}`,
      serverErrors > 0 && `${plural(serverErrors, "server error")} ${inWindow}`,
    ]
      .filter(Boolean)
      .join(" · ");
  }
  const method = insight.method!;
  if (isExact(answer)) {
    return [
      traffic(method.calls, "call", answer, range),
      `avg ${duration(method.avgMs)}`,
      method.errors > 0 && `${plural(method.errors, "error")} ${inWindow}`,
    ]
      .filter(Boolean)
      .join(" · ");
  }
  // Kept traces lean slow and failing, so an average would overstate.
  return [
    `≥ ${traffic(method.calls, "call", answer, range)}`,
    method.errors > 0 && `≥ ${plural(method.errors, "error")} ${inWindow}`,
    coverageLabel(answer),
  ]
    .filter(Boolean)
    .join(" · ");
}

/**
 * The hover, as blocks. Names and messages come from production and are
 * never to be read as Markdown: a `text` is escaped by whoever renders it,
 * and `code` goes in a code span.
 */
export type HoverPart =
  | { kind: "text"; text: string; bold?: boolean }
  | { kind: "code"; text: string }
  | { kind: "link"; text: string; page: string };
export type HoverBlock = HoverPart[][];

export function hoverBlocks(
  insight: MethodInsight,
  answer: InsightsAnswer,
  range: Range,
  applicationName: string,
  details: DetailsAnswer | null,
  notes: string[],
  now: number,
): HoverBlock[] {
  const { source, method } = insight.target;
  const text = (value: string): HoverPart => ({ kind: "text", text: value });
  const bold = (value: string): HoverPart => ({
    kind: "text",
    text: value,
    bold: true,
  });
  const window = windowLabel(answer, range);
  const blocks: HoverBlock[] = [];
  const isRoute = insight.routes.length > 0;

  blocks.push([
    [
      bold(
        isRoute
          ? insight.routes
              .map((route) => `${route.method ?? "ANY"} ${route.path}`)
              .join(", ")
          : `${source.name}.${method.name}`,
      ),
      text(` · ${applicationName} · last ${window}`),
    ],
  ]);

  if (isRoute) {
    const total = (key: "requests" | "serverErrors" | "clientErrors") =>
      sum(insight.routes.map((route) => route[key]));
    const p50 = quantile(insight, "p50Ms");
    const p95 = quantile(insight, "p95Ms");
    const previous = details?.previousP95Ms;
    blocks.push([
      [
        text(
          [
            plural(total("requests"), "request"),
            p50 && `p50 ${p50}`,
            p95 && `p95 ${p95}`,
          ]
            .filter(Boolean)
            .join(" · "),
        ),
      ],
      [
        text(
          [
            plural(total("serverErrors"), "server error"),
            plural(total("clientErrors"), "client error"),
            previous !== null &&
              previous !== undefined &&
              `p95 was ${duration(previous)} in the ${window} before`,
          ]
            .filter(Boolean)
            .join(" · "),
        ),
      ],
    ]);
  }
  if (insight.method) {
    const numbers = insight.method;
    const exact = isExact(answer);
    const floor = exact ? "" : "at least ";
    const line = [
      `${floor}${plural(numbers.calls, "call")}`,
      `avg ${duration(numbers.avgMs)}`,
      `own code ${duration(numbers.ownMs)}`,
      `slowest ${duration(numbers.maxMs)}`,
      `${floor}${plural(numbers.errors, "error")}`,
    ].join(" · ");
    blocks.push([
      ...(isRoute ? [[bold("The method itself")]] : []),
      [text(line)],
      ...(exact ? [] : [[text(coverageNote(answer))]]),
    ]);
  }

  if (details?.errors.length) {
    blocks.push([
      [bold("Recent errors")],
      ...details.errors.map((error): HoverPart[] => [
        { kind: "code", text: error.name ?? "Error" },
        text(
          ` ${error.message ?? ""} · ${ago(now - Date.parse(error.lastSeenAt))}`,
        ),
      ]),
    ]);
  }
  if (details?.slowestQuery) {
    const query = details.slowestQuery;
    blocks.push([
      [
        bold("Slowest query"),
        text(
          query.amongRequests > 1
            ? ` in the newest ${query.amongRequests} requests`
            : " in the newest request",
        ),
      ],
      [
        { kind: "code", text: query.statement },
        text(` ${duration(query.durationMs)}`),
      ],
    ]);
  }
  if (notes.length) {
    blocks.push(notes.map((note) => [text(note)]));
  }

  const links: HoverPart[] = [];
  const link = (label: string, page: string) => {
    if (links.length) {
      links.push(text(" · "));
    }
    links.push({ kind: "link", text: label, page });
  };
  link(isRoute ? "Open route" : "Open class", pageOf(insight));
  if (details?.slowestQuery) {
    link(
      "Open slowest request",
      `requests/${encodeURIComponent(details.slowestQuery.requestId)}/details`,
    );
  }
  if (details?.errors.length) {
    link("Open errors", "errors");
  }
  // Right under the heading: on a busy route the end of a hover is cut off.
  blocks[0]!.push(links);
  return blocks;
}

function coverageNote(answer: InsightsAnswer): string {
  if (answer.keepRateChanged) {
    return "The share of traces kept changed in this window, so counts are the least there was and averages may be off.";
  }
  if (answer.coverage.kind === "sampled") {
    return `${percent(answer.coverage.keepRate ?? 0)} of ordinary traces are kept, and every slow or failed one: counts are the least there was, and averages lean slow.`;
  }
  return "Part of this window was recorded at a reduced rate: counts are the least there was, and averages lean slow.";
}

/** The dashboard page behind a line, under the project's own root. */
export function pageOf(insight: MethodInsight): string {
  const route = [...insight.routes].sort((a, b) => b.requests - a.requests)[0];
  if (!route) {
    return `services?class=${encodeURIComponent(insight.target.source.name)}`;
  }
  const method = route.method
    ? `&method=${encodeURIComponent(route.method)}`
    : "";
  return `requests/details?id=${encodeURIComponent(route.path)}${method}`;
}

export function ago(ms: number): string {
  const minutes = Math.max(0, Math.round(ms / 60_000));
  if (minutes < 1) {
    return "just now";
  }
  if (minutes < 60) {
    return `${minutes} min ago`;
  }
  const hours = Math.round(minutes / 60);
  return hours < 48 ? `${hours} h ago` : `${Math.round(hours / 24)} days ago`;
}
