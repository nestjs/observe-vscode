import { describe, expect, it } from "vitest";
import { describeRequest, matchInsights, targetsOf } from "../src/insights.js";
import { parseRoutingSetup, parseSource } from "../src/source.js";
import { answerOf, methodRow, NO_SETUP, routeRow } from "./helpers.js";

const names = (text: string) =>
  parseSource(text).map(({ name, methods }) => [
    name,
    methods.map((method) => method.name),
  ]);

describe("parseSource", () => {
  it("finds the methods the agent traces, and no others", () => {
    expect(
      names(`
        @Injectable()
        export class OrdersService {
          constructor(private readonly repo: Repo) {}
          static create() {}
          get total() { return 1; }
          set total(v) {}
          arrow = async () => {};
          abstract later(): void;
          find(id: string): void;
          find(id: number): void;
          async find(id: any) {}
          private price() {}
          *stream() {}
          ['computed']() {}
          #hidden() {}
        }
      `),
    ).toEqual([["OrdersService", ["find", "price", "stream"]]]);
  });

  it("leaves data classes and modules out", () => {
    expect(
      names(`
        @Entity() class Order { total() { return 1; } }
        @Module({}) class AppModule { configure() {} }
        class CreateOrderDto { id: string; }
      `),
    ).toEqual([]);
  });

  it("keeps reading a file that is half typed", () => {
    expect(
      names(`
        @Controller('orders')
        export class OrdersController {
          @Get(':id')
          findOne(@Param('id') id: string) { return this.orders. }
          @Post()
          create(
      `)[0],
    ).toEqual(["OrdersController", expect.arrayContaining(["findOne"])]);
  });

  it("places the line above the decorators, and the hover on the name", () => {
    const text = `class A {\n  /** Doc. */\n  @Get()\n  async one() {}\n}`;
    const method = parseSource(text)[0]!.methods[0]!;
    expect(text.slice(method.start)).toMatch(/^@Get/);
    expect(text.slice(method.nameStart, method.nameEnd)).toBe("one");
  });
});

describe("routing read from source", () => {
  const paths = (text: string, main = "", prefix = "") => {
    const request = describeRequest(
      { projectId: "p", range: "1d" },
      targetsOf(parseSource(text), parseRoutingSetup(main), prefix),
    );
    return request!.paths;
  };

  it("follows a constant of the same file, and gives up on one from another", () => {
    expect(
      paths(
        `const BASE = 'orders'; @Controller(BASE) class A { @Get('x') x() {} }`,
      ),
    ).toEqual(["/orders/x"]);
    expect(
      paths(`@Controller(Paths.Orders) class A { @Get('x') x() {} }`),
    ).toEqual([]);
    expect(
      paths(`@Controller({ ...shared }) class A { @Get('x') x() {} }`),
    ).toEqual([]);
  });

  it("asks with and without what main.ts adds, since some routes are left out of it", () => {
    expect(
      paths(
        `@Controller('a') class A { @Get() x() {} }`,
        `app.setGlobalPrefix('/api/'); app.enableVersioning({ type: VersioningType.URI, defaultVersion: ['1', '2'] });`,
      ),
    ).toEqual(["/a", "/api/a", "/api/v1/a", "/api/v2/a", "/v1/a", "/v2/a"]);
  });

  it("ignores versioning that is not in the path", () => {
    expect(
      paths(
        `@Controller({ path: 'a', version: '1' }) class A { @Get() x() {} }`,
        `app.enableVersioning({ type: VersioningType.HEADER, header: 'v' });`,
      ),
    ).toEqual(["/a"]);
  });

  it("takes a prefix from the settings", () => {
    expect(
      paths(`@Controller('a') class A { @Get() x() {} }`, "", "gateway/"),
    ).toEqual(["/a", "/gateway/a"]);
  });
});

describe("describeRequest", () => {
  const scope = { projectId: "p", applicationId: "a", range: "1d" } as const;

  it("carries class names and route paths, and nothing else of the file", () => {
    const text = `
      // a secret comment
      @Controller('orders')
      export class OrdersController {
        private key = 'sk_live_123';
        @Post(':id') create(dto: SecretDto) { return 'password'; }
      }`;
    expect(
      describeRequest(scope, targetsOf(parseSource(text), NO_SETUP, "")),
    ).toEqual({
      ...scope,
      classes: ["OrdersController"],
      paths: ["/orders/:id"],
    });
  });

  it("asks nothing about a file without a traced method", () => {
    expect(describeRequest(scope, [])).toBeNull();
  });

  it("stays within what the server takes", () => {
    const text = Array.from(
      { length: 60 },
      (_, i) =>
        `@Controller('c${i}') class C${i} { ${Array.from({ length: 10 }, (_, j) => `@Get('m${j}') m${j}() {}`).join(" ")} }`,
    ).join("\n");
    const request = describeRequest(
      scope,
      targetsOf(parseSource(text), NO_SETUP, ""),
    )!;
    expect(request.classes).toHaveLength(50);
    expect(request.paths).toHaveLength(300);
  });
});

describe("matchInsights", () => {
  const text = `
    @Controller({ path: 'orders', version: ['1', '2'] })
    class OrdersController {
      @Get() list() {}
      @All('any') any() {}
      helper() {}
    }`;
  const setup = parseRoutingSetup(
    `app.setGlobalPrefix('api'); app.enableVersioning();`,
  );
  const targets = targetsOf(parseSource(text), setup, "");

  it("gives a method without data no entry at all", () => {
    expect(matchInsights(targets, answerOf({}))).toEqual([]);
  });

  it("adds up the versions of one handler, and takes no look-alike with them", () => {
    const [list] = matchInsights(
      targets,
      answerOf({
        routes: [
          routeRow({ path: "/api/v1/orders", requests: 10 }),
          routeRow({ path: "/api/v2/orders", requests: 5 }),
          // The same path without the prefix is another service's.
          routeRow({ path: "/orders", requests: 1000 }),
          routeRow({ path: "/api/v1/orders", method: "POST", requests: 99 }),
        ],
      }),
    );
    expect(list!.routes.map((route) => route.requests)).toEqual([10, 5]);
  });

  it("matches every method of an @All handler", () => {
    const [any] = matchInsights(
      targets,
      answerOf({
        routes: [
          routeRow({ path: "/api/v1/orders/any", method: "PUT" }),
          routeRow({ path: "/api/v1/orders/any", method: "GET" }),
        ],
      }),
    );
    expect(any!.target.method.name).toBe("any");
    expect(any!.routes).toHaveLength(2);
  });

  it("matches a class by its whole name", () => {
    const matched = matchInsights(
      targets,
      answerOf({
        methods: [
          methodRow({ className: "OrdersController", methodKey: "helper" }),
          methodRow({ className: "MyOrdersController", methodKey: "list" }),
        ],
      }),
    );
    expect(matched.map(({ target }) => target.method.name)).toEqual(["helper"]);
  });
});
