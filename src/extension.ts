import * as vscode from "vscode";
import {
  ApiFailure,
  DetailsAnswer,
  DetailsRequest,
  InsightsAnswer,
  InsightsRequest,
  ObserveApi,
  ProjectsAnswer,
  Range,
} from "./api.js";
import { AnswerCache } from "./cache.js";
import { Choice, guessApplication } from "./guess.js";
import {
  describeRequest,
  matchInsights,
  MethodInsight,
  Target,
  targetsOf,
} from "./insights.js";
import { renderHover } from "./markdown.js";
import { apiUrl, openInBrowser, Session } from "./session.js";
import { parseSource } from "./source.js";
import {
  coverageLabel,
  hoverBlocks,
  lensText,
  pageOf,
  rangeLabel,
} from "./text.js";
import { WorkspaceFacts } from "./workspace.js";

const SELECTION_KEY = "nestjsObserve.selection";
/** How long a hover waits for its second half before showing the first alone. */
const HOVER_WAIT_MS = 2_000;
const SYMBOLS_WAIT_MS = 400;
const NOT_APPLICATION_CODE =
  /(\.(spec|test|e2e-spec|int-spec|d)\.ts$)|\/node_modules\//;

/** A read-only page, so closing it does not ask to save it. */
const SENT_PAGE = vscode.Uri.parse(
  "nestjs-observe:/Sent to NestJS Observe.jsonc",
);

/** The project and application picked for this workspace. Kept by the editor, not in a file. */
interface Selection {
  dashboardUrl: string;
  projectId: string;
  publicId: string;
  projectName: string;
  /** Null for every application of the project together. */
  applicationId: string | null;
  applicationName: string;
}

/** What one open file shows, and the request it came from. */
interface FileState {
  key: string;
  targets: Target[];
  answer: InsightsAnswer;
  insights: MethodInsight[];
}

export async function activate(context: vscode.ExtensionContext) {
  const session = new Session(context.secrets, context.extension.id);
  await session.load();
  const extension = new Extension(context, session);
  context.subscriptions.push(session, extension);
}

class Extension
  implements vscode.CodeLensProvider, vscode.HoverProvider, vscode.Disposable
{
  private readonly subscriptions: vscode.Disposable[] = [];
  private readonly lensesChanged = new vscode.EventEmitter<void>();
  readonly onDidChangeCodeLenses = this.lensesChanged.event;
  private readonly cache = new AnswerCache();
  private readonly facts = new WorkspaceFacts(() => this.lensesChanged.fire());
  private readonly status = vscode.window.createStatusBarItem(
    "nestjsObserve.status",
    vscode.StatusBarAlignment.Right,
    50,
  );
  private readonly log = vscode.window.createOutputChannel("NestJS Observe", {
    log: true,
  });
  /** By document, so that editing a file keeps its lines until it is saved. */
  private readonly files = new Map<string, FileState>();
  private failure: ApiFailure | null = null;
  private settingUp = false;
  private readonly sentChanged = new vscode.EventEmitter<vscode.Uri>();
  private sent = "";

  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly session: Session,
  ) {
    const selector = { language: "typescript" };
    const command = (name: string, run: (...args: any[]) => unknown) =>
      vscode.commands.registerCommand(`nestjsObserve.${name}`, run);
    this.status.name = "NestJS Observe";
    this.status.command = "nestjsObserve.menu";
    this.subscriptions.push(
      this.lensesChanged,
      this.facts,
      this.status,
      this.log,
      vscode.window.registerUriHandler(session),
      this.sentChanged,
      vscode.workspace.registerTextDocumentContentProvider(SENT_PAGE.scheme, {
        onDidChange: this.sentChanged.event,
        provideTextDocumentContent: () => this.sent,
      }),
      vscode.languages.registerCodeLensProvider(selector, this),
      vscode.languages.registerHoverProvider(selector, this),
      command("signIn", () => this.signIn()),
      command("signOut", () => this.session.signOut()),
      command("selectApplication", () => this.selectApplication()),
      command("selectRange", () => this.selectRange()),
      command("toggle", () => this.setting("enabled", !this.enabled)),
      command("refresh", () => this.reset()),
      command("showSent", () => this.showSent()),
      command("menu", () => this.menu()),
      command("open", (page: string) => this.open(page)),
      session.onDidChange(() => {
        this.reset();
        void this.ensureSelection(false);
      }),
      vscode.workspace.onDidChangeConfiguration((event) => {
        if (event.affectsConfiguration("nestjsObserve")) {
          this.reset({ keepAnswers: true });
        }
      }),
      // What asks again: saving, and coming back to a file or to the window.
      // An answer under five minutes old is not asked for again by either.
      vscode.workspace.onDidSaveTextDocument(() => this.lensesChanged.fire()),
      vscode.window.onDidChangeActiveTextEditor((editor) => {
        void this.updateStatus(editor);
        this.lensesChanged.fire();
      }),
      vscode.window.onDidChangeWindowState(({ focused }) => {
        if (focused) {
          this.lensesChanged.fire();
        }
      }),
      vscode.workspace.onDidCloseTextDocument((document) =>
        this.files.delete(document.uri.toString()),
      ),
    );
    void this.updateStatus(vscode.window.activeTextEditor);
  }

  dispose() {
    this.subscriptions.forEach((subscription) => subscription.dispose());
  }

  // ---- What is shown -------------------------------------------------------

  async provideCodeLenses(
    document: vscode.TextDocument,
  ): Promise<vscode.CodeLens[]> {
    const file = await this.fileState(document);
    if (!file) {
      return [];
    }
    return file.insights.map((insight) => {
      const at = document.positionAt(insight.target.method.start);
      return new vscode.CodeLens(new vscode.Range(at, at), {
        title: lensText(insight, file.answer, this.range),
        tooltip: "Open in NestJS Observe",
        command: "nestjsObserve.open",
        arguments: [pageOf(insight)],
      });
    });
  }

  async provideHover(
    document: vscode.TextDocument,
    position: vscode.Position,
  ): Promise<vscode.Hover | undefined> {
    const offset = document.offsetAt(position);
    const file = await this.fileState(document);
    const insight = file?.insights.find(
      ({ target: { method } }) =>
        method.nameStart <= offset && offset <= method.nameEnd,
    );
    const selection = this.selection;
    if (!file || !insight || !selection) {
      return undefined;
    }
    const [details, notes] = await Promise.all([
      within(HOVER_WAIT_MS, this.details(insight, selection)),
      this.notes(insight),
    ]);
    const { method } = insight.target;
    const content = new vscode.MarkdownString(
      renderHover(
        hoverBlocks(
          insight,
          file.answer,
          this.range,
          selection.applicationName,
          details ?? null,
          notes,
          Date.now(),
        ),
        (page) => pageUrl(selection, page),
      ),
    );
    return new vscode.Hover(
      content,
      new vscode.Range(
        document.positionAt(method.nameStart),
        document.positionAt(method.nameEnd),
      ),
    );
  }

  /**
   * The file's methods with the numbers known for them. Answers at once with
   * what is at hand and asks for the rest behind it; the lines are drawn
   * again when that arrives.
   */
  private async fileState(
    document: vscode.TextDocument,
  ): Promise<FileState | null> {
    const selection = this.selection;
    if (
      !this.enabled ||
      !this.session.token ||
      !selection ||
      !(await this.isApplicationCode(document))
    ) {
      return null;
    }
    const id = document.uri.toString();
    const targets = await this.targets(document);
    const request = describeRequest(scopeOf(selection, this.range), targets);
    if (!request) {
      return null;
    }
    const shown = this.files.get(id);
    const key = `insights ${JSON.stringify(request)}`;
    // A name being typed is not a name to ask about: until the file is
    // saved, its lines follow the code with the numbers they have.
    if (document.isDirty && shown && shown.key !== key) {
      const insights = matchInsights(targets, shown.answer);
      return { ...shown, targets, insights };
    }
    if (this.cache.isDue(key)) {
      void this.ask(key, request);
    }
    const answer = this.cache.peek<InsightsAnswer>(key);
    if (!answer) {
      return null;
    }
    const state = {
      key,
      targets,
      answer,
      insights: matchInsights(targets, answer),
    };
    this.files.set(id, state);
    return state;
  }

  private async targets(document: vscode.TextDocument): Promise<Target[]> {
    const prefix = vscode.workspace
      .getConfiguration("nestjsObserve", document.uri)
      .get("routePrefix", "");
    return targetsOf(
      parseSource(document.getText()),
      await this.facts.routingSetup(document),
      prefix,
    );
  }

  private async isApplicationCode(
    document: vscode.TextDocument,
  ): Promise<boolean> {
    return (
      document.languageId === "typescript" &&
      !NOT_APPLICATION_CODE.test(document.uri.path) &&
      (await this.facts.isNest(document))
    );
  }

  /** What to know about a method's numbers that the numbers do not say. */
  private async notes({ target }: MethodInsight): Promise<string[]> {
    const notes: string[] = [];
    if (target.source.hasPrivateNames) {
      notes.push(
        "This class has #private members, so calls it makes to its own methods are not counted.",
      );
    }
    const { name } = target.source;
    const symbols = await within(
      SYMBOLS_WAIT_MS,
      vscode.commands.executeCommand<vscode.SymbolInformation[] | undefined>(
        "vscode.executeWorkspaceSymbolProvider",
        name,
      ),
    );
    const files = new Set(
      (symbols ?? [])
        .filter(
          (symbol) =>
            symbol.name === name &&
            symbol.kind === vscode.SymbolKind.Class &&
            !NOT_APPLICATION_CODE.test(symbol.location.uri.path),
        )
        .map((symbol) => symbol.location.uri.toString()),
    );
    if (files.size > 1) {
      notes.push(
        `${files.size} classes here are named ${name}. Within one application their numbers are added together.`,
      );
    }
    return notes;
  }

  // ---- Asking --------------------------------------------------------------

  private get api(): ObserveApi | null {
    const { token } = this.session;
    return token ? new ObserveApi(apiUrl(), token) : null;
  }

  private async ask(key: string, request: InsightsRequest): Promise<void> {
    const api = this.api;
    if (!api) {
      return;
    }
    try {
      await this.cache.get(key, () => {
        this.log.debug(
          `Asking about ${request.classes.length} classes and ${request.paths.length} route paths`,
        );
        return api.insights(request);
      });
      this.failure = null;
    } catch (error) {
      await this.failed(error);
    }
    void this.updateStatus(vscode.window.activeTextEditor);
    this.lensesChanged.fire();
  }

  private async details(
    insight: MethodInsight,
    selection: Selection,
  ): Promise<DetailsAnswer | undefined> {
    const { api } = this;
    if (!api) {
      return undefined;
    }
    const route = [...insight.routes].sort(
      (a, b) => b.requests - a.requests,
    )[0];
    const request: DetailsRequest = {
      ...scopeOf(selection, this.range),
      className: insight.target.source.name,
      methodKey: insight.target.method.name,
      // One route has one history; several are not compared as one.
      ...(route && insight.routes.length === 1
        ? { route: { method: route.method ?? undefined, path: route.path } }
        : {}),
    };
    try {
      return await this.cache.get(`details ${JSON.stringify(request)}`, () =>
        api.methodDetails(request),
      );
    } catch (error) {
      await this.failed(error);
      return undefined;
    }
  }

  /** Quiet: the status bar says what is wrong, and nothing pops up. */
  private async failed(error: unknown): Promise<void> {
    if (!(error instanceof ApiFailure)) {
      this.log.error(error instanceof Error ? error : String(error));
      return;
    }
    this.log.warn(error.message);
    this.failure = error;
    if (error.kind === "signed-out") {
      await this.session.signOut();
      this.failure = error;
      void this.updateStatus(vscode.window.activeTextEditor);
    }
  }

  private reset({ keepAnswers = false } = {}) {
    if (!keepAnswers) {
      this.cache.clear();
      this.files.clear();
    }
    this.failure = null;
    void this.updateStatus(vscode.window.activeTextEditor);
    this.lensesChanged.fire();
  }

  // ---- Choosing ------------------------------------------------------------

  private get enabled(): boolean {
    return vscode.workspace
      .getConfiguration("nestjsObserve")
      .get("enabled", true);
  }

  private get range(): Range {
    const range = vscode.workspace
      .getConfiguration("nestjsObserve")
      .get<string>("range");
    return range === "1h" || range === "7d" ? range : "1d";
  }

  private setting(name: string, value: unknown) {
    const configuration = vscode.workspace.getConfiguration("nestjsObserve");
    const workspace = configuration.inspect(name)?.workspaceValue !== undefined;
    return configuration.update(
      name,
      value,
      workspace
        ? vscode.ConfigurationTarget.Workspace
        : vscode.ConfigurationTarget.Global,
    );
  }

  private get selection(): Selection | null {
    return this.context.workspaceState.get<Selection>(SELECTION_KEY) ?? null;
  }

  private async signIn() {
    try {
      if (await this.session.signIn()) {
        await this.ensureSelection(true);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.log.warn(message);
      void vscode.window.showErrorMessage(message);
    }
  }

  /** The project and application, guessed from the workspace's own names or asked for once. */
  private async ensureSelection(ask: boolean): Promise<void> {
    if (this.selection || !this.api || this.settingUp) {
      return;
    }
    this.settingUp = true;
    try {
      const answer = await this.api.projects();
      const guess = guessApplication(
        answer.projects,
        await this.facts.applicationHints(),
      );
      if (guess) {
        await this.select(answer, guess.project, guess);
        const change = "Change";
        void vscode.window
          .showInformationMessage(
            `Showing production numbers of ${this.selection!.applicationName} in ${guess.project.name}.`,
            change,
          )
          .then((picked) => {
            if (picked === change) {
              void this.selectApplication();
            }
          });
      } else if (ask) {
        await this.pick(answer);
      }
    } catch (error) {
      await this.failed(error);
    } finally {
      this.settingUp = false;
      void this.updateStatus(vscode.window.activeTextEditor);
    }
  }

  private async selectApplication() {
    const { api } = this;
    if (!api) {
      return this.signIn();
    }
    try {
      await this.pick(await api.projects());
    } catch (error) {
      await this.failed(error);
      if (error instanceof ApiFailure) {
        void vscode.window.showErrorMessage(error.message);
      }
    }
  }

  private async pick(answer: ProjectsAnswer) {
    if (answer.projects.length === 0) {
      void vscode.window.showInformationMessage(
        answer.notIncluded > 0
          ? "The editor extension is part of the paid plans, and none of your projects is on one."
          : "You have no projects in NestJS Observe yet.",
      );
      return;
    }
    const project =
      answer.projects.length === 1
        ? answer.projects[0]!
        : (
            await vscode.window.showQuickPick(
              answer.projects.map((entry) => ({ label: entry.name, entry })),
              { title: "NestJS Observe: project for this workspace" },
            )
          )?.entry;
    if (!project) {
      return;
    }
    const picked = await vscode.window.showQuickPick(
      [
        ...project.applications.map((application) => ({
          label: application.displayName || application.name,
          description: application.displayName ? application.name : undefined,
          application: application as Choice["application"] | null,
        })),
        {
          label: "All applications",
          description: "numbers added together",
          application: null,
        },
      ],
      { title: `NestJS Observe: application in ${project.name}` },
    );
    if (picked) {
      await this.select(answer, project, picked);
    }
  }

  private async select(
    answer: ProjectsAnswer,
    project: Choice["project"],
    { application }: { application: Choice["application"] | null },
  ) {
    await this.context.workspaceState.update(SELECTION_KEY, {
      dashboardUrl: answer.dashboardUrl,
      projectId: project.id,
      publicId: project.publicId,
      projectName: project.name,
      applicationId: application?.id ?? null,
      applicationName: application
        ? application.displayName || application.name
        : project.name,
    } satisfies Selection);
    this.reset();
  }

  private async selectRange() {
    const ranges: Range[] = ["1h", "1d", "7d"];
    const picked = await vscode.window.showQuickPick(
      ranges.map((range) => ({
        label: `Last ${rangeLabel(range)}`,
        description: range === this.range ? "current" : undefined,
        range,
      })),
      { title: "NestJS Observe: time range" },
    );
    if (picked) {
      await this.setting("range", picked.range);
    }
  }

  // ---- The status bar ------------------------------------------------------

  private async updateStatus(editor: vscode.TextEditor | undefined) {
    const signedIn = !!this.session.token;
    void vscode.commands.executeCommand(
      "setContext",
      "nestjsObserve.signedIn",
      signedIn,
    );
    if (!editor || !(await this.isApplicationCode(editor.document))) {
      this.status.hide();
      return;
    }
    const { selection, failure } = this;
    const parts: string[] = [];
    let tooltip = "Production numbers above your methods";
    if (!this.enabled) {
      parts.push("Observe: off");
    } else if (!signedIn) {
      parts.push("Observe: sign in");
      tooltip = failure?.message ?? tooltip;
    } else if (!selection) {
      parts.push("Observe: choose application");
      tooltip = failure?.message ?? tooltip;
    } else {
      parts.push("Observe", selection.applicationName);
      if (failure) {
        parts.push(
          {
            unreachable: "offline",
            "not-included": "not in plan",
            "no-access": "no access",
            "signed-out": "signed out",
          }[failure.kind],
        );
        tooltip = failure.message;
      } else {
        parts.push(rangeLabel(this.range));
        const file = this.files.get(editor.document.uri.toString());
        const coverage = file && coverageLabel(file.answer);
        if (coverage) {
          parts.push(coverage);
        }
        tooltip = `${selection.projectName}: ${selection.applicationName}, last ${rangeLabel(this.range)}`;
      }
    }
    this.status.text = `$(pulse) ${parts.join(" · ")}`;
    this.status.tooltip = tooltip;
    this.status.show();
  }

  private async menu() {
    const { selection } = this;
    const item = (label: string, command: string, description?: string) => ({
      label,
      description,
      command,
    });
    const signedIn = !!this.session.token;
    const picked = await vscode.window.showQuickPick(
      [
        ...(signedIn
          ? [
              item(
                "$(server) Project and application",
                "selectApplication",
                selection
                  ? `${selection.projectName}: ${selection.applicationName}`
                  : "not chosen",
              ),
            ]
          : [item("$(sign-in) Sign in", "signIn", "opens your browser")]),
        item(
          "$(history) Time range",
          "selectRange",
          `last ${rangeLabel(this.range)}`,
        ),
        item(
          this.enabled ? "$(eye-closed) Hide numbers" : "$(eye) Show numbers",
          "toggle",
        ),
        ...(signedIn
          ? [
              item("$(refresh) Refresh numbers", "refresh"),
              ...(selection
                ? [item("$(link-external) Open dashboard", "open")]
                : []),
              item("$(shield) Show what is sent for this file", "showSent"),
              item("$(sign-out) Sign out", "signOut"),
            ]
          : []),
      ],
      { title: this.failure?.message ?? "NestJS Observe" },
    );
    if (picked) {
      await vscode.commands.executeCommand(`nestjsObserve.${picked.command}`);
    }
  }

  private async open(page = "") {
    const { selection } = this;
    if (selection) {
      await openInBrowser(pageUrl(selection, page));
    }
  }

  /** The request body for the file in front, as it goes out. */
  private async showSent() {
    const document = vscode.window.activeTextEditor?.document;
    if (!document) {
      return;
    }
    const { selection } = this;
    const request = describeRequest(
      selection
        ? scopeOf(selection, this.range)
        : { projectId: "(none chosen yet)", range: this.range },
      (await this.isApplicationCode(document))
        ? await this.targets(document)
        : [],
    );
    const content = request
      ? [
          "// Everything NestJS Observe is sent about this file: the names of its",
          "// classes, and the paths its routes may have. No code, no file names.",
          "// Hovering a method sends its name, its class and its route as well.",
          JSON.stringify(request, null, 2),
        ].join("\n")
      : "// Nothing is sent for this file.";
    this.sent = content;
    this.sentChanged.fire(SENT_PAGE);
    await vscode.window.showTextDocument(SENT_PAGE, { preview: true });
  }
}

const scopeOf = (selection: Selection, range: Range) => ({
  projectId: selection.projectId,
  ...(selection.applicationId
    ? { applicationId: selection.applicationId }
    : {}),
  range,
});

const pageUrl = (selection: Selection, page: string) =>
  `${selection.dashboardUrl}/dashboard/projects/${encodeURIComponent(selection.publicId)}${page ? `/${page}` : ""}`;

/** The value, or undefined when it takes longer than someone waits for it. */
function within<T>(
  ms: number,
  value: Thenable<T>,
): Promise<Awaited<T> | undefined> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(undefined), ms);
    Promise.resolve(value).then(
      (result) => {
        clearTimeout(timer);
        resolve(result);
      },
      () => {
        clearTimeout(timer);
        resolve(undefined);
      },
    );
  });
}
