import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { ApiFailure, ObserveApi } from "../src/api.js";
import { AnswerCache } from "../src/cache.js";
import { guessApplication, serviceIdsIn } from "../src/guess.js";
import { beginSignIn, finishSignIn } from "../src/oauth.js";

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status });

describe("ObserveApi", () => {
  const call = async (response: Response | Error) => {
    const fetcher = vi.fn(async (..._args: any[]) => {
      if (response instanceof Error) {
        throw response;
      }
      return response;
    });
    const api = new ObserveApi("https://api.example", "omcp_x", fetcher as any);
    return { fetcher, result: await api.projects().catch((error) => error) };
  };

  it.each([
    ["signed-out", json(401, {})],
    ["not-included", json(403, { feature: "mcp" })],
    ["no-access", json(403, {})],
    ["no-access", json(404, {})],
    ["unreachable", json(429, {})],
    ["unreachable", json(503, {})],
    ["unreachable", new Response("<html>", { status: 200 })],
    ["unreachable", new TypeError("fetch failed")],
  ])("reads as %s", async (kind, response) => {
    const { result } = await call(response);
    expect(result).toBeInstanceOf(ApiFailure);
    expect(result.kind).toBe(kind);
  });

  it("follows no redirect with the token in hand", async () => {
    const { fetcher } = await call(json(200, {}));
    expect(fetcher.mock.calls[0]![1]).toMatchObject({ redirect: "error" });
  });
});

describe("AnswerCache", () => {
  const setup = () => {
    let now = 1_000_000;
    const cache = new AnswerCache(() => now);
    return { cache, pass: (minutes: number) => (now += minutes * 60_000) };
  };

  it("asks once for two who look at the same time, then not for five minutes", async () => {
    const { cache, pass } = setup();
    const ask = vi.fn(async () => "answer");
    await Promise.all([cache.get("a", ask), cache.get("a", ask)]);
    pass(4);
    expect(await cache.get("a", ask)).toBe("answer");
    expect(ask).toHaveBeenCalledTimes(1);
    pass(1);
    await cache.get("a", ask);
    expect(ask).toHaveBeenCalledTimes(2);
  });

  it("waits longer after each failure, for every file, and keeps what it had for an hour", async () => {
    const { cache, pass } = setup();
    const offline = vi.fn(async () => {
      throw new ApiFailure("unreachable", "");
    });
    await cache.get("a", async () => "old");
    pass(5);
    await expect(cache.get("a", offline)).rejects.toThrow();
    expect(cache.peek("a")).toBe("old");
    await cache.get("b", offline);
    expect(offline).toHaveBeenCalledTimes(1);
    pass(1);
    await expect(cache.get("b", offline)).rejects.toThrow();
    pass(1);
    expect(cache.isDue("b")).toBe(false);
    pass(1);
    expect(cache.isDue("b")).toBe(true);
    pass(60);
    expect(cache.peek("a")).toBeUndefined();
  });

  it("drops an answer that arrives after it was cleared", async () => {
    const { cache } = setup();
    let answer!: (value: string) => void;
    const asking = cache.get(
      "a",
      () => new Promise<string>((resolve) => (answer = resolve)),
    );
    cache.clear();
    answer("the last account's");
    await asking;
    expect(cache.peek("a")).toBeUndefined();
  });
});

describe("guessApplication", () => {
  const application = (name: string, displayName: string | null = null) => ({
    id: name,
    name,
    displayName,
  });
  const projects = [
    {
      id: "1",
      publicId: "p1",
      name: "Shop",
      applications: [application("orders-api"), application("billing")],
    },
    {
      id: "2",
      publicId: "p2",
      name: "Staging",
      applications: [application("billing", "Billing API")],
    },
  ];

  it("takes the strongest name that fits one application", () => {
    expect(
      guessApplication(projects, ["billing", "@acme/orders_api"])?.application
        .name,
    ).toBe("orders-api");
  });

  it("does not choose between two, nor guess from nothing", () => {
    expect(guessApplication(projects, ["billing"])).toBeNull();
    expect(guessApplication(projects, ["other"])).toBeNull();
  });

  it("needs no name when there is only one application", () => {
    expect(guessApplication([{ ...projects[1]! }], [])?.application.name).toBe(
      "billing",
    );
  });

  it("reads the agent's serviceId, when it is spelled out", () => {
    expect(
      serviceIdsIn(
        "forRoot({ serviceId: 'orders-api' }), { serviceId: env.ID }, { serviceId: `a-${b}` }",
      ),
    ).toEqual(["orders-api"]);
  });
});

describe("sign-in", () => {
  const begin = async () => {
    const fetcher = vi.fn(async (url: string, _init: any) =>
      url.endsWith("/register")
        ? json(201, { client_id: "client" })
        : json(200, { access_token: "omcp_token" }),
    );
    const pending = await beginSignIn(
      "https://api.example",
      "vscode://nestjs.observe/signed-in?windowId=1",
      "Cursor",
      fetcher as any,
    );
    return { fetcher, pending };
  };

  it("asks to read only, with a challenge only this editor can answer", async () => {
    const { fetcher, pending } = await begin();
    expect(JSON.parse(fetcher.mock.calls[0]![1].body)).toMatchObject({
      client_name: "NestJS Observe for Cursor",
      redirect_uris: ["vscode://nestjs.observe/signed-in?windowId=1"],
    });
    const query = new URL(pending.authorizeUrl).searchParams;
    expect(query.get("scope")).toBe("mcp:read");
    expect(query.get("redirect_uri")).toBe(pending.redirectUri);
    expect(query.get("code_challenge")).toBe(
      createHash("sha256").update(pending.verifier).digest("base64url"),
    );
    expect(pending.authorizeUrl).not.toContain(pending.verifier);
  });

  it("exchanges the code it is handed for a token", async () => {
    const { fetcher, pending } = await begin();
    await expect(
      finishSignIn(
        pending,
        `windowId=1&code=abc&state=${pending.state}`,
        fetcher as any,
      ),
    ).resolves.toBe("omcp_token");
    const body = new URLSearchParams(fetcher.mock.calls[1]![1].body);
    expect(body.get("code_verifier")).toBe(pending.verifier);
  });

  it("takes no answer to a question it did not ask", async () => {
    const { fetcher, pending } = await begin();
    await expect(
      finishSignIn(pending, "code=abc&state=other", fetcher as any),
    ).rejects.toThrow("started somewhere else");
    expect(fetcher).toHaveBeenCalledTimes(1);
    await expect(
      finishSignIn(
        pending,
        `error=access_denied&state=${pending.state}`,
        fetcher as any,
      ),
    ).rejects.toThrow("declined");
  });
});
