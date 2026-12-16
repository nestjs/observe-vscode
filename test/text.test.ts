import { describe, expect, it } from "vitest";
import { DetailsAnswer, InsightsAnswer } from "../src/api.js";
import { matchInsights, targetsOf } from "../src/insights.js";
import { codeSpan, escapeMarkdown, renderHover } from "../src/markdown.js";
import { parseSource } from "../src/source.js";
import {
  ago,
  count,
  duration,
  hoverBlocks,
  lensText,
  pageOf,
} from "../src/text.js";
import { answerOf, methodRow, NO_SETUP, routeRow } from "./helpers.js";

const targets = targetsOf(
  parseSource(`
    @Controller('orders') class OrdersController { @Get() list() {} }
    class OrdersService { create() {} }`),
  NO_SETUP,
  "",
);
const only = (answer: InsightsAnswer) => matchInsights(targets, answer)[0]!;
const lens = (answer: InsightsAnswer, range: "1h" | "1d" | "7d" = "1d") =>
  lensText(only(answer), answer, range);

describe("the line above a method", () => {
  it("gives a route its full numbers, sampled or not", () => {
    const routes = [routeRow({ serverErrors: 3 })];
    const line = "4.2k requests/h · p95 180 ms · 3 server errors in 24 h";
    expect(lens(answerOf({ routes }))).toBe(line);
    expect(
      lens(answerOf({ routes, coverage: { kind: "sampled", keepRate: 0.05 } })),
    ).toBe(line);
  });

  it("gives any other method its average", () => {
    expect(lens(answerOf({ methods: [methodRow({ errors: 1 })] }))).toBe(
      "4.2k calls/h · avg 64 ms · 1 error in 24 h",
    );
  });

  it.each([
    ["sampled", { kind: "sampled", keepRate: 0.05 }, false, "sampled 5%"],
    ["paced", { kind: "notable-only", keepRate: null }, false, "partial data"],
    ["paused", { kind: "errors-only", keepRate: null }, false, "partial data"],
    [
      "re-configured",
      { kind: "complete", keepRate: null },
      true,
      "sampling changed",
    ],
  ] as const)(
    "gives a %s method the least there was, and no average",
    (_case, coverage, keepRateChanged, label) => {
      expect(
        lens(
          answerOf({
            coverage,
            keepRateChanged,
            methods: [methodRow({ calls: 6240, errors: 2 })],
          }),
        ),
      ).toBe(`≥ 260 calls/h · ≥ 2 errors in 24 h · ${label}`);
    },
  );

  it("counts rather than rates what happens less than hourly", () => {
    expect(
      lens(answerOf({ methods: [methodRow({ calls: 1, avgMs: 0.42 })] })),
    ).toBe("1 call in 24 h · avg 0.4 ms");
  });

  it("gives a range of p95 for a handler with several routes", () => {
    const [versions] = targetsOf(
      parseSource(`@Controller(['a', 'b']) class C { @Get() x() {} }`),
      NO_SETUP,
      "",
    );
    const answer = answerOf({
      routes: [
        routeRow({ path: "/a", p95Ms: 120 }),
        routeRow({ path: "/b", p95Ms: 1800 }),
      ],
    });
    expect(
      lensText(matchInsights([versions!], answer)[0]!, answer, "1d"),
    ).toContain("p95 120 ms to 1.8 s");
  });

  it("names the days the plan keeps when they are fewer than asked for", () => {
    const answer = answerOf({
      window: { from: "", to: "", minutes: 3 * 24 * 60, clampedByPlan: true },
      methods: [methodRow({ errors: 4 })],
    });
    expect(lens(answer, "7d")).toContain("4 errors in 3 days");
  });
});

describe("numbers", () => {
  it.each([
    [0.4, "0.4"],
    [7, "7"],
    [310.4, "310"],
    [999, "999"],
    [999.7, "1k"],
    [4200, "4.2k"],
    [101_000, "101k"],
    [999_900, "1M"],
    [1_300_000, "1.3M"],
  ])("writes %s as %s", (value, text) => expect(count(value)).toBe(text));

  it.each([
    [0.01, "under 0.1 ms"],
    [0.42, "0.4 ms"],
    [9.97, "10 ms"],
    [180.2, "180 ms"],
    [999.6, "1 s"],
    [1900, "1.9 s"],
    [12_400, "12 s"],
    [59_960, "1 min"],
    [90_000, "1.5 min"],
  ])("writes %s ms as %s", (value, text) => expect(duration(value)).toBe(text));

  it.each([
    [10_000, "just now"],
    [5 * 60_000, "5 min ago"],
    [2 * 3_600_000, "2 h ago"],
    [72 * 3_600_000, "3 days ago"],
  ])("writes an age of %s as %s", (value, text) =>
    expect(ago(value)).toBe(text),
  );
});

describe("the hover", () => {
  const now = Date.parse("2026-12-16T12:00:00Z");
  const details: DetailsAnswer = {
    previousP95Ms: 121,
    errors: [
      {
        fingerprint: "f",
        name: "QueryFailedError",
        message: "![x](https://evil.example/a.png) [click](command:evil) `",
        lastSeenAt: "2026-12-16T10:00:00Z",
      },
    ],
    slowestQuery: {
      statement: "SELECT order_items",
      system: "pg",
      durationMs: 1900,
      requestId: "id/1",
      requestDurationMs: 2100,
      at: "",
      amongRequests: 200,
    },
    unread: [],
  };
  const render = (answer: InsightsAnswer, more: DetailsAnswer | null) =>
    renderHover(
      hoverBlocks(only(answer), answer, "1d", "orders-api", more, [], now),
      (page) => `https://observe.example/${page}`,
    );

  it("shows errors, the slowest query and where to look", () => {
    const text = render(answerOf({ routes: [routeRow({})] }), details);
    expect(text).toContain("p95 was 121 ms in the 24 h before");
    expect(text).toContain("`QueryFailedError`");
    expect(text).toContain("`SELECT order_items` 1\\.9 s");
    expect(text).toContain(
      "[Open slowest request](<https://observe.example/requests/id%2F1/details>)",
    );
  });

  it("draws nothing an error message asks for", () => {
    const text = render(answerOf({ routes: [routeRow({})] }), details);
    expect(text).not.toContain("](https://evil");
    expect(text).not.toContain("](command:");
    expect(text).toContain("\\!\\[x\\]\\(https\\:\\/\\/evil");
  });

  it("stands without its second half", () => {
    const text = render(answerOf({ routes: [routeRow({})] }), null);
    expect(text).toContain("101k requests");
    expect(text).not.toContain("Recent errors");
  });

  it("says why a sampled average leans slow", () => {
    const text = render(
      answerOf({
        coverage: { kind: "sampled", keepRate: 0.05 },
        methods: [methodRow({})],
      }),
      null,
    );
    expect(text).toContain("at least 101k calls");
    expect(text).toContain("averages lean slow");
  });

  it("escapes every mark Markdown reads, and keeps it on one line", () => {
    expect(escapeMarkdown("a*b\n\n# <b>www.x.y</b>")).toBe(
      "a\\*b \\# \\<b\\>www\\.x\\.y\\<\\/b\\>",
    );
    expect(codeSpan("a``b`")).toBe("``` a``b` ```");
  });
});

describe("pageOf", () => {
  it("opens the route, or the class", () => {
    expect(pageOf(only(answerOf({ routes: [routeRow({})] })))).toBe(
      "requests/details?id=%2Forders&method=GET",
    );
    expect(pageOf(only(answerOf({ methods: [methodRow({})] })))).toBe(
      "services?class=OrdersService",
    );
  });
});
