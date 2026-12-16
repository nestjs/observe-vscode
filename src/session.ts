import * as vscode from "vscode";
import { beginSignIn, finishSignIn, PendingSignIn } from "./oauth.js";

const SECRET_KEY = "nestjsObserve.session";
const SIGN_IN_TIMEOUT_MS = 10 * 60_000;

export const apiUrl = () =>
  vscode.workspace
    .getConfiguration("nestjsObserve")
    .get<string>("apiUrl", "")
    .trim()
    .replace(/\/+$/, "");

/**
 * Opens an address exactly as spelled. The editor takes a string as well as a
 * Uri, and a Uri would rewrite the escapes inside a query value.
 */
export const openInBrowser = (url: string) =>
  vscode.env.openExternal(url as unknown as vscode.Uri);

/**
 * The token, in the editor's secret storage (the system keychain), beside
 * the address of the server that issued it: it is only ever sent back there.
 */
export class Session implements vscode.UriHandler, vscode.Disposable {
  private current: { apiUrl: string; token: string } | null = null;
  private waiting: ((query: string) => void) | null = null;
  private readonly changed = new vscode.EventEmitter<void>();
  readonly onDidChange = this.changed.event;
  private readonly subscription: vscode.Disposable;

  constructor(
    private readonly secrets: vscode.SecretStorage,
    private readonly extensionId: string,
  ) {
    // Another window signed in or out.
    this.subscription = secrets.onDidChange(async ({ key }) => {
      if (key === SECRET_KEY) {
        const before = this.current?.token;
        await this.load();
        // This window hears of its own changes too, and has acted on them.
        if (this.current?.token !== before) {
          this.changed.fire();
        }
      }
    });
  }

  dispose() {
    this.subscription.dispose();
    this.changed.dispose();
  }

  get token(): string | null {
    return this.current?.apiUrl === apiUrl() ? this.current.token : null;
  }

  async load(): Promise<void> {
    try {
      const stored = await this.secrets.get(SECRET_KEY);
      this.current = stored ? JSON.parse(stored) : null;
    } catch {
      this.current = null;
    }
  }

  handleUri(uri: vscode.Uri): void {
    if (uri.path === "/signed-in") {
      this.waiting?.(uri.query);
    }
  }

  async signIn(): Promise<boolean> {
    return vscode.window.withProgress(
      {
        location: vscode.ProgressLocation.Notification,
        title: "Finish signing in to NestJS Observe in your browser",
        cancellable: true,
      },
      async (_progress, cancellation) => {
        // Through asExternalUri, which also makes it work in a remote window
        // or a browser-hosted editor. Registered as given: the server takes
        // no other address back.
        const callback = await vscode.env.asExternalUri(
          vscode.Uri.parse(
            `${vscode.env.uriScheme}://${this.extensionId}/signed-in`,
          ),
        );
        const pending = await beginSignIn(
          apiUrl(),
          callback.toString(true),
          vscode.env.appName,
        );
        // Listening before the browser opens: an approval can be quick.
        const answer = this.waitForBrowser(cancellation);
        await openInBrowser(pending.authorizeUrl);
        const query = await answer;
        if (query === null) {
          return false;
        }
        await this.store(pending, await finishSignIn(pending, query));
        return true;
      },
    );
  }

  async signOut(): Promise<void> {
    this.current = null;
    await this.secrets.delete(SECRET_KEY);
    this.changed.fire();
  }

  private async store(pending: PendingSignIn, token: string) {
    this.current = { apiUrl: pending.apiUrl, token };
    await this.secrets.store(SECRET_KEY, JSON.stringify(this.current));
    this.changed.fire();
  }

  private waitForBrowser(
    cancellation: vscode.CancellationToken,
  ): Promise<string | null> {
    return new Promise((resolve) => {
      const finish = (query: string | null) => {
        clearTimeout(timer);
        listener.dispose();
        this.waiting = null;
        resolve(query);
      };
      // A second attempt replaces the first, which then ends quietly.
      const timer = setTimeout(() => finish(null), SIGN_IN_TIMEOUT_MS);
      const listener = cancellation.onCancellationRequested(() => finish(null));
      this.waiting = finish;
    });
  }
}
