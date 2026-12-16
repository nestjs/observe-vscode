import { createHash, randomBytes } from "node:crypto";

/**
 * Sign-in through the browser: the OAuth flow of Observe's MCP server, as any
 * MCP client uses it. The extension registers itself, sends the person to
 * approve, and exchanges the code it is handed back, which only the holder of
 * the PKCE verifier can do. It asks for a read-only token.
 */

const CLIENT_NAME = "NestJS Observe for";
const TIMEOUT_MS = 15_000;

export interface PendingSignIn {
  apiUrl: string;
  clientId: string;
  redirectUri: string;
  state: string;
  verifier: string;
  authorizeUrl: string;
}

export async function beginSignIn(
  apiUrl: string,
  redirectUri: string,
  editorName: string,
  fetcher: typeof fetch = fetch,
): Promise<PendingSignIn> {
  const registered = (await post(
    `${apiUrl}/oauth/register`,
    JSON.stringify({
      client_name: `${CLIENT_NAME} ${editorName}`,
      redirect_uris: [redirectUri],
      token_endpoint_auth_method: "none",
      grant_types: ["authorization_code"],
      response_types: ["code"],
    }),
    "application/json",
    fetcher,
  )) as { client_id?: unknown };
  if (typeof registered.client_id !== "string") {
    throw new Error("NestJS Observe did not accept the sign-in request.");
  }
  const verifier = randomBytes(32).toString("base64url");
  const state = randomBytes(16).toString("base64url");
  const authorizeUrl = `${apiUrl}/oauth/authorize?${new URLSearchParams({
    response_type: "code",
    client_id: registered.client_id,
    redirect_uri: redirectUri,
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
    scope: "mcp:read",
    state,
  })}`;
  return {
    apiUrl,
    clientId: registered.client_id,
    redirectUri,
    state,
    verifier,
    authorizeUrl,
  };
}

/** The token for what the browser handed back. Throws when it was refused. */
export async function finishSignIn(
  pending: PendingSignIn,
  query: string,
  fetcher: typeof fetch = fetch,
): Promise<string> {
  const params = new URLSearchParams(query);
  if (params.get("state") !== pending.state) {
    throw new Error("This sign-in was started somewhere else. Try again.");
  }
  const code = params.get("code");
  if (!code) {
    throw new Error(
      params.get("error") === "access_denied"
        ? "Sign-in was declined."
        : "Sign-in did not finish. Try again.",
    );
  }
  const answer = (await post(
    `${pending.apiUrl}/oauth/token`,
    new URLSearchParams({
      grant_type: "authorization_code",
      code,
      client_id: pending.clientId,
      redirect_uri: pending.redirectUri,
      code_verifier: pending.verifier,
    }).toString(),
    "application/x-www-form-urlencoded",
    fetcher,
  )) as { access_token?: unknown };
  if (typeof answer.access_token !== "string") {
    throw new Error("Sign-in did not finish. Try again.");
  }
  return answer.access_token;
}

async function post(
  url: string,
  body: string,
  contentType: string,
  fetcher: typeof fetch,
): Promise<unknown> {
  let response: Response;
  try {
    response = await fetcher(url, {
      method: "POST",
      headers: { "Content-Type": contentType, Accept: "application/json" },
      body,
      redirect: "error",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    throw new Error("NestJS Observe cannot be reached. Try again later.");
  }
  if (!response.ok) {
    throw new Error(`Sign-in was refused (${response.status}). Try again.`);
  }
  return response.json();
}
