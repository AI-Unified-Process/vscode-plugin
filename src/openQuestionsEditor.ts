import { execFile } from 'node:child_process';
import * as os from 'node:os';
import * as vscode from 'vscode';
import { TEMPLATE } from './core/openQuestions';

const VIEW_TYPE = 'aiup.openQuestionsEditor';
const TEXT_SYNC_DELAY_MS = 300;
const FILES_SYNC_DELAY_MS = 1000;
/** The default location of the aiup-core skill `open-questions`. */
const DEFAULT_PATH = 'docs/open_questions.md';
/** Detail editor next to or below the table; one choice for every open questions editor, as in the IntelliJ plugin. */
const LAYOUT_KEY = 'aiup.openQuestions.layout';
const EXCLUDE = '**/{node_modules,target,build,dist,out,.git}/**';

type Inbound =
  | { type: 'ready' }
  | { type: 'changed'; text: string }
  | { type: 'open'; path: string; line: number }
  | { type: 'openAsText' }
  | { type: 'layout'; layout: Layout };

type Layout = 'horizontal' | 'vertical';

interface SpecFile {
  path: string;
  text: string;
}

/**
 * Opens `open_questions.md` in the open questions editor of the AI Unified Process
 * Studio (UC-059 / UC-060): a filterable table of the questions next to a detail editor,
 * as in the IntelliJ plugin. The editor and the text editor ("Reopen Editor With… → Text
 * Editor") share the text document: an edit in the editor replaces the document text, in
 * which every unchanged question keeps its exact text; an edit of the text is read back
 * (debounced). The elements a question can name come from the Markdown files next to the
 * open questions file (`docs/`), use cases, requirements, glossary and entity model.
 */
export class OpenQuestionsEditorProvider implements vscode.CustomTextEditorProvider {
  static readonly viewType = VIEW_TYPE;

  private readonly editors = new Set<OpenQuestionsEditor>();

  constructor(
    private readonly extensionUri: vscode.Uri,
    private readonly state: vscode.Memento,
  ) {}

  resolveCustomTextEditor(document: vscode.TextDocument, panel: vscode.WebviewPanel): void {
    const editor = new OpenQuestionsEditor(document, panel, this.extensionUri, {
      get: () => this.state.get<Layout>(LAYOUT_KEY, 'horizontal'),
      set: (layout) => this.setLayout(layout, editor),
    });
    this.editors.add(editor);
    panel.onDidDispose(() => this.editors.delete(editor));
  }

  /** Remembers the layout and applies it to every other open questions editor that is open. */
  private setLayout(layout: Layout, origin: OpenQuestionsEditor): void {
    void this.state.update(LAYOUT_KEY, layout);
    this.editors.forEach((editor) => {
      if (editor !== origin) editor.showLayout(layout);
    });
  }

  /**
   * Opens the open questions of the workspace; without a file yet, offers to create it
   * at the default location from the template of the aiup-core skill.
   */
  static async openWorkspaceQuestions(): Promise<void> {
    const found = await vscode.workspace.findFiles('**/open_questions.md', EXCLUDE, 20);
    let target: vscode.Uri | undefined = found[0];
    if (found.length > 1) {
      const choice = await vscode.window.showQuickPick(
        found
          .sort((a, b) => a.path.localeCompare(b.path))
          .map((uri) => ({ label: vscode.workspace.asRelativePath(uri), uri })),
        { title: 'Open Questions' },
      );
      if (!choice) return;
      target = choice.uri;
    }
    if (!target) {
      const folder = vscode.workspace.workspaceFolders?.[0];
      if (!folder) {
        void vscode.window.showInformationMessage('Open a folder to record open questions.');
        return;
      }
      const create = 'Create';
      const answer = await vscode.window.showInformationMessage(
        `There are no open questions yet. Create ${DEFAULT_PATH}?`,
        create,
      );
      if (answer !== create) return;
      target = vscode.Uri.joinPath(folder.uri, DEFAULT_PATH);
      await vscode.workspace.fs.writeFile(target, Buffer.from(TEMPLATE, 'utf8'));
    }
    await vscode.commands.executeCommand('vscode.openWith', target, VIEW_TYPE);
  }
}

class OpenQuestionsEditor {
  private readonly disposables: vscode.Disposable[] = [];
  /** The text the editor shows, so neither side echoes a change back to its origin. */
  private syncedText: string | undefined;
  private textTimer: NodeJS.Timeout | undefined;
  private filesTimer: NodeJS.Timeout | undefined;
  private readonly specRoot: vscode.Uri;

  constructor(
    private readonly document: vscode.TextDocument,
    private readonly panel: vscode.WebviewPanel,
    extensionUri: vscode.Uri,
    private readonly layout: { get(): Layout; set(layout: Layout): void },
  ) {
    this.specRoot = vscode.Uri.joinPath(document.uri, '..');
    const media = vscode.Uri.joinPath(extensionUri, 'media');
    panel.webview.options = { enableScripts: true, localResourceRoots: [media] };
    panel.webview.html = html(panel.webview, media);
    panel.webview.onDidReceiveMessage((message: Inbound) => void this.onMessage(message), undefined, this.disposables);
    vscode.workspace.onDidChangeTextDocument(
      (event) => {
        if (event.contentChanges.length === 0) return;
        if (event.document.uri.toString() === document.uri.toString()) this.schedulePush();
        else if (this.isSpecFile(event.document.uri)) this.scheduleFiles();
      },
      undefined,
      this.disposables,
    );
    const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(this.specRoot, '**/*.md'));
    watcher.onDidCreate(() => this.scheduleFiles(), undefined, this.disposables);
    watcher.onDidChange(() => this.scheduleFiles(), undefined, this.disposables);
    watcher.onDidDelete(() => this.scheduleFiles(), undefined, this.disposables);
    this.disposables.push(watcher);
    panel.onDidDispose(() => this.dispose(), undefined, this.disposables);
  }

  private async onMessage(message: Inbound): Promise<void> {
    switch (message?.type) {
      case 'ready': {
        const [files, user] = await Promise.all([this.specFiles(), userName(this.document.uri)]);
        this.syncedText = this.document.getText();
        const readOnly = vscode.workspace.fs.isWritableFileSystem(this.document.uri.scheme) === false;
        void this.panel.webview.postMessage({
          type: 'init',
          text: this.syncedText,
          readOnly,
          user,
          files,
          layout: this.layout.get(),
        });
        break;
      }
      case 'changed':
        await this.applyEdit(message.text);
        break;
      case 'open': {
        const uri = vscode.Uri.parse(message.path);
        const position = new vscode.Position(Math.max(0, message.line), 0);
        await vscode.window.showTextDocument(uri, {
          preview: false,
          selection: new vscode.Range(position, position),
        });
        break;
      }
      case 'layout':
        this.layout.set(message.layout);
        break;
      case 'openAsText':
        await vscode.commands.executeCommand('vscode.openWith', this.document.uri, 'default');
        break;
    }
  }

  showLayout(layout: Layout): void {
    void this.panel.webview.postMessage({ type: 'setLayout', layout });
  }

  private isSpecFile(uri: vscode.Uri): boolean {
    return uri.path.toLowerCase().endsWith('.md') && uri.toString().startsWith(this.specRoot.toString() + '/');
  }

  /** The Markdown files next to the open questions file; open editors win over the disk. */
  private async specFiles(): Promise<SpecFile[]> {
    const uris = await vscode.workspace.findFiles(new vscode.RelativePattern(this.specRoot, '**/*.md'), EXCLUDE);
    const open = new Map(vscode.workspace.textDocuments.map((doc) => [doc.uri.toString(), doc]));
    const files = await Promise.all(
      uris
        .filter((uri) => uri.toString() !== this.document.uri.toString())
        .map(async (uri): Promise<SpecFile | undefined> => {
          const doc = open.get(uri.toString());
          if (doc) return { path: uri.toString(), text: doc.getText() };
          try {
            return { path: uri.toString(), text: Buffer.from(await vscode.workspace.fs.readFile(uri)).toString('utf8') };
          } catch {
            return undefined;
          }
        }),
    );
    return files.filter((file): file is SpecFile => file !== undefined);
  }

  private async applyEdit(text: string): Promise<void> {
    this.syncedText = text;
    if (this.document.getText() === text) return;
    const edit = new vscode.WorkspaceEdit();
    edit.replace(this.document.uri, new vscode.Range(0, 0, this.document.lineCount, 0), text);
    await vscode.workspace.applyEdit(edit);
  }

  private schedulePush(): void {
    if (this.textTimer) clearTimeout(this.textTimer);
    this.textTimer = setTimeout(() => {
      const text = this.document.getText();
      // before the webview is ready it reads the document itself
      if (this.syncedText === undefined || text === this.syncedText) return;
      this.syncedText = text;
      void this.panel.webview.postMessage({ type: 'setText', text });
    }, TEXT_SYNC_DELAY_MS);
  }

  private scheduleFiles(): void {
    if (this.filesTimer) clearTimeout(this.filesTimer);
    this.filesTimer = setTimeout(async () => {
      if (this.syncedText === undefined) return;
      void this.panel.webview.postMessage({ type: 'setFiles', files: await this.specFiles() });
    }, FILES_SYNC_DELAY_MS);
  }

  private dispose(): void {
    if (this.textTimer) clearTimeout(this.textTimer);
    if (this.filesTimer) clearTimeout(this.filesTimer);
    this.disposables.forEach((d) => d.dispose());
    this.disposables.length = 0;
  }
}

/** UC-059 A1 / UC-060: the person who raises or answers — Git's user.name, else the account name. */
function userName(uri: vscode.Uri): Promise<string> {
  const fallback = (): string => {
    try {
      return os.userInfo().username;
    } catch {
      return '';
    }
  };
  if (uri.scheme !== 'file') return Promise.resolve(fallback());
  return new Promise((resolve) => {
    execFile('git', ['config', 'user.name'], { cwd: vscode.Uri.joinPath(uri, '..').fsPath, timeout: 3000 }, (error, stdout) => {
      const name = error ? '' : stdout.trim();
      resolve(name || fallback());
    });
  });
}

function nonce(): string {
  const chars = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
  return Array.from({ length: 32 }, () => chars.charAt(Math.floor(Math.random() * chars.length))).join('');
}

function html(webview: vscode.Webview, media: vscode.Uri): string {
  const id = nonce();
  const script = webview.asWebviewUri(vscode.Uri.joinPath(media, 'open-questions-editor.js'));
  const style = webview.asWebviewUri(vscode.Uri.joinPath(media, 'open-questions-editor.css'));
  return /* html */ `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta http-equiv="Content-Security-Policy"
        content="default-src 'none'; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${id}';">
  <link rel="stylesheet" href="${style}">
  <title>Open Questions</title>
</head>
<body>
  <div id="root"></div>
  <script nonce="${id}" src="${script}"></script>
</body>
</html>`;
}
