import "reflect-metadata";
import {
  All,
  Controller,
  Get,
  Module,
  Post,
  Version,
  VERSION_NEUTRAL,
  VersioningType,
} from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { routeGroups } from "../src/routes.js";
import { parseRoutingSetup, parseSource } from "../src/source.js";

const PLAIN = "plain";

@Controller("orders")
class OrdersController {
  @Get()
  list() {}
  @Version("2")
  @Get("export")
  exported() {}
  @Get(":id")
  one() {}
  @Post(["/:id/refund", "refunds/:id/"])
  refund() {}
  @All("any")
  any() {}
}

@Controller({ path: ["carts", "baskets"], version: ["1", VERSION_NEUTRAL] })
class CartsController {
  @Get("items")
  items() {}
}

@Controller()
class RootController {
  @Get()
  root() {}
  @Get(PLAIN)
  constant() {}
}

@Module({ controllers: [OrdersController, CartsController, RootController] })
class AppModule {}

/**
 * The paths Nest itself hands the agent for this file's controllers, against
 * the ones the extension works out from this file's text.
 */
async function registeredRoutes(setup: string): Promise<string[]> {
  const app = await NestFactory.create(AppModule, { logger: false });
  if (setup.includes("setGlobalPrefix")) {
    app.setGlobalPrefix("api");
  }
  if (setup.includes("enableVersioning")) {
    app.enableVersioning({ type: VersioningType.URI, defaultVersion: "1" });
  }
  const seen: string[] = [];
  const adapter = app.getHttpAdapter() as any;
  adapter.setOnRouteTriggered((_method: number, path: string) =>
    seen.push(path),
  );
  await app.init();
  const stack = adapter.getInstance().router.stack as any[];
  const server = await app.listen(0);
  const { port } = server.address();
  for (const layer of stack) {
    if (!layer.route) {
      continue;
    }
    const path = (layer.route.path as string).replace(/:(\w+)/g, "7");
    const method = layer.route.stack[0].method?.toUpperCase() ?? "GET";
    await fetch(`http://127.0.0.1:${port}${path}`, { method });
  }
  await app.close();
  return [...new Set(seen)].sort();
}

describe("route candidates against Nest's own router", () => {
  it.each([
    ["no prefix, no versions", ""],
    ["a global prefix", `app.setGlobalPrefix('api');`],
    [
      "a prefix and URI versions",
      `app.setGlobalPrefix('api');
       app.enableVersioning({ type: VersioningType.URI, defaultVersion: '1' });`,
    ],
  ])("spells every route as Nest does, with %s", async (_case, main) => {
    const classes = parseSource(readFileSync(__filename, "utf8"));
    const setup = parseRoutingSetup(main);
    const candidates = classes
      .flatMap((source) =>
        source.methods.map((method) =>
          method.routes.length
            ? routeGroups(source, method.routes, setup, "")[0]!.routes
            : [],
        ),
      )
      .flat()
      .map(({ path }) => path);

    expect([...new Set(candidates)].sort()).toEqual(
      await registeredRoutes(main),
    );
  });
});
