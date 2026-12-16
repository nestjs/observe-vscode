import * as vscode from "vscode";
import { serviceIdsIn } from "./guess.js";
import { parseRoutingSetup, RoutingSetup } from "./source.js";

const EXCLUDE = "**/{node_modules,dist,build,coverage}/**";
/** Where Nest applications set their prefix and versions, main.ts above all. */
const SETUP_FILES = "**/{main,bootstrap,server,app.setup,setup-app}.ts";
const NO_SETUP: RoutingSetup = { globalPrefix: null, versioning: null };

const decoder = new TextDecoder();
const read = async (uri: vscode.Uri) => {
  try {
    return decoder.decode(await vscode.workspace.fs.readFile(uri));
  } catch {
    return null;
  }
};

const directoryOf = (uri: vscode.Uri) => uri.path.replace(/\/[^/]*$/, "");

/** What the extension reads of the workspace besides the open file. It reads, and sends none of it. */
export class WorkspaceFacts implements vscode.Disposable {
  private readonly nestDirectories = new Map<string, Promise<boolean>>();
  private setups: Promise<
    Array<{ directory: string; setup: RoutingSetup }>
  > | null = null;
  private readonly watchers: vscode.Disposable[];

  constructor(onChange: () => void) {
    const setup = vscode.workspace.createFileSystemWatcher(SETUP_FILES);
    const packages =
      vscode.workspace.createFileSystemWatcher("**/package.json");
    const forget = () => {
      this.setups = null;
      this.nestDirectories.clear();
      onChange();
    };
    this.watchers = [setup, packages].flatMap((watcher) => [
      watcher,
      ...[watcher.onDidChange, watcher.onDidCreate, watcher.onDidDelete].map(
        (event) =>
          event((uri) => {
            if (!uri.path.includes("/node_modules/")) {
              forget();
            }
          }),
      ),
    ]);
  }

  dispose() {
    this.watchers.forEach((watcher) => watcher.dispose());
  }

  /** Whether a package.json between the file and its workspace folder depends on Nest. */
  async isNest(document: vscode.TextDocument): Promise<boolean> {
    const folder = vscode.workspace.getWorkspaceFolder(document.uri);
    if (!folder) {
      return false;
    }
    let directory = directoryOf(document.uri);
    while (directory.length >= folder.uri.path.length) {
      let known = this.nestDirectories.get(directory);
      if (!known) {
        known = read(
          document.uri.with({ path: `${directory}/package.json` }),
        ).then((text) => !!text && /"@nestjs\/(core|common)"/.test(text));
        this.nestDirectories.set(directory, known);
      }
      if (await known) {
        return true;
      }
      directory = directory.replace(/\/[^/]*$/, "");
    }
    return false;
  }

  /** How the application nearest to this file sets up its routes. */
  async routingSetup(document: vscode.TextDocument): Promise<RoutingSetup> {
    this.setups ??= this.readSetups();
    const directory = directoryOf(document.uri).split("/");
    let best = NO_SETUP;
    let bestDepth = -1;
    for (const candidate of await this.setups) {
      const segments = candidate.directory.split("/");
      let shared = 0;
      while (
        shared < segments.length &&
        segments[shared] === directory[shared]
      ) {
        shared += 1;
      }
      if (shared > bestDepth) {
        bestDepth = shared;
        best = candidate.setup;
      }
    }
    return best;
  }

  private async readSetups() {
    const files = await vscode.workspace.findFiles(SETUP_FILES, EXCLUDE, 100);
    const byDirectory = new Map<string, RoutingSetup>();
    for (const file of files.sort((a, b) => a.path.localeCompare(b.path))) {
      const text = await read(file);
      if (text === null) {
        continue;
      }
      const setup = parseRoutingSetup(text);
      const known = byDirectory.get(directoryOf(file)) ?? NO_SETUP;
      byDirectory.set(directoryOf(file), {
        globalPrefix: known.globalPrefix ?? setup.globalPrefix,
        versioning: known.versioning ?? setup.versioning,
      });
    }
    return [...byDirectory].map(([directory, setup]) => ({
      directory,
      setup,
    }));
  }

  /** Names this workspace's application goes by, strongest first. */
  async applicationHints(): Promise<string[]> {
    const [modules, packages] = await Promise.all([
      vscode.workspace.findFiles(
        "**/{*.module,main,*observe*}.ts",
        EXCLUDE,
        200,
      ),
      vscode.workspace.findFiles("**/package.json", EXCLUDE, 20),
    ]);
    const serviceIds: string[] = [];
    for (const file of modules) {
      serviceIds.push(...serviceIdsIn((await read(file)) ?? ""));
    }
    const packageNames: string[] = [];
    for (const file of packages) {
      try {
        const { name } = JSON.parse((await read(file)) ?? "{}");
        if (typeof name === "string") {
          packageNames.push(name);
        }
      } catch {
        // Not JSON just now; the other names will do.
      }
    }
    return [
      ...serviceIds,
      ...packageNames,
      ...(vscode.workspace.workspaceFolders ?? []).map(({ name }) => name),
    ];
  }
}
