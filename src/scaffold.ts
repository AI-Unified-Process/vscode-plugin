import * as vscode from 'vscode';
import { IGNORED_DIRECTORIES } from './core/commentScan';
import { WorkspaceIndex } from './workspaceIndex';

const OFFERED_KEY = 'aiup.useCaseAnnotationOffered';

const USE_CASE_TEMPLATE = `import java.lang.annotation.Documented;
import java.lang.annotation.ElementType;
import java.lang.annotation.Retention;
import java.lang.annotation.RetentionPolicy;
import java.lang.annotation.Target;

@Target(ElementType.METHOD)
@Retention(RetentionPolicy.RUNTIME)
@Documented
public @interface UseCase {

\tString id();

\tString scenario() default "Main Success Scenario";

\tString[] businessRules() default {};

}
`;

/** The attribute shape of the aiup-blazor-dotnet test skills (`dotnet-test`, `bunit-test`, `playwright-test`). */
const USE_CASE_ATTRIBUTE_TEMPLATE = (namespace: string): string => `namespace ${namespace};

[AttributeUsage(AttributeTargets.Method, AllowMultiple = false)]
public sealed class UseCaseAttribute(string id) : Attribute
{
    public string Id { get; } = id;
    public string Scenario { get; set; } = "Main Success Scenario";
    public string[] BusinessRules { get; set; } = [];
    public string[] Requirements { get; set; } = [];
}
`;

const CREATE_JAVA = 'Create UseCase.java';
const CREATE_CSHARP = 'Create UseCaseAttribute.cs';

/**
 * The VS Code port of the IntelliJ setup balloon: when the workspace contains
 * Markdown Use Case specs but no `UseCase` annotation type, offer (once per
 * workspace) to scaffold `UseCase.java` into a chosen source root — or, in a
 * .NET workspace, `UseCaseAttribute.cs` into a chosen project.
 */
export async function maybeOfferScaffold(
  context: vscode.ExtensionContext,
  index: WorkspaceIndex,
): Promise<void> {
  if (context.workspaceState.get<boolean>(OFFERED_KEY)) {
    return;
  }
  await index.ensureReady();
  if (!index.hasAnyUseCaseSpec() || index.hasUseCaseAnnotationType()) {
    return;
  }
  const dotnet = (await findProjectFiles(1)).length > 0;
  const java = index.hasJavaFiles() || !dotnet;
  const actions = [...(dotnet ? [CREATE_CSHARP] : []), ...(java ? [CREATE_JAVA] : [])];
  await context.workspaceState.update(OFFERED_KEY, true);
  const action = await vscode.window.showInformationMessage(
    'This workspace has AI Unified Process Use Case specs but no UseCase annotation type. ' +
      `${actions.join(' or ')} so tests can reference their specs?`,
    ...actions,
  );
  if (action === CREATE_JAVA) {
    await vscode.commands.executeCommand('aiup.createUseCaseJava');
  } else if (action === CREATE_CSHARP) {
    await vscode.commands.executeCommand('aiup.createUseCaseAttribute');
  }
}

/**
 * Creates `Traceability/UseCaseAttribute.cs` in a chosen .NET project (test
 * projects first), in the namespace the user confirms.
 */
export async function createUseCaseAttribute(): Promise<void> {
  const project = await pickProject();
  if (!project) {
    return;
  }
  const namespace = await vscode.window.showInputBox({
    title: 'Namespace for UseCaseAttribute.cs',
    prompt: 'C# namespace the attribute is created in',
    value: project.defaultNamespace,
    validateInput: (value) =>
      /^[A-Za-z_]\w*(\.[A-Za-z_]\w*)*$/.test(value) ? undefined : 'Not a valid C# namespace',
  });
  if (namespace === undefined) {
    return;
  }

  const directory = vscode.Uri.joinPath(project.directory, 'Traceability');
  const file = vscode.Uri.joinPath(directory, 'UseCaseAttribute.cs');
  try {
    await vscode.workspace.fs.stat(file);
    void vscode.window.showInformationMessage('UseCaseAttribute.cs already exists — opening it.');
  } catch {
    await vscode.workspace.fs.createDirectory(directory);
    await vscode.workspace.fs.writeFile(
      file,
      new TextEncoder().encode(USE_CASE_ATTRIBUTE_TEMPLATE(namespace)),
    );
  }
  await vscode.window.showTextDocument(file);
}

function findProjectFiles(maxResults?: number): Thenable<vscode.Uri[]> {
  return vscode.workspace.findFiles(
    '**/*.csproj',
    `**/{${IGNORED_DIRECTORIES.join(',')}}/**`,
    maxResults,
  );
}

interface ProjectChoice {
  directory: vscode.Uri;
  defaultNamespace: string;
}

async function pickProject(): Promise<ProjectChoice | undefined> {
  const projects = await findProjectFiles();
  const items = await Promise.all(
    projects.map(async (uri) => {
      const name = uri.path.slice(uri.path.lastIndexOf('/') + 1).replace(/\.csproj$/i, '');
      return {
        label: name,
        description: vscode.workspace.asRelativePath(uri, false),
        isTest: /tests?\b/i.test(name),
        choice: {
          directory: vscode.Uri.joinPath(uri, '..'),
          defaultNamespace: (await rootNamespace(uri)) ?? name.replace(/[^\w.]/g, '_'),
        } as ProjectChoice | undefined,
      };
    }),
  );
  items.sort((a, b) => Number(b.isTest) - Number(a.isTest) || a.label.localeCompare(b.label));

  const browseItem = { label: 'Choose folder…', description: '', isTest: false, choice: undefined };
  const picked = await vscode.window.showQuickPick([...items, browseItem], {
    title: 'Test project for UseCaseAttribute.cs',
  });
  if (!picked) {
    return undefined;
  }
  if (picked.choice) {
    return picked.choice;
  }
  const chosen = await vscode.window.showOpenDialog({
    canSelectFiles: false,
    canSelectMany: false,
    canSelectFolders: true,
    openLabel: 'Use as project folder',
  });
  if (!chosen?.[0]) {
    return undefined;
  }
  const folderName = chosen[0].path.slice(chosen[0].path.lastIndexOf('/') + 1);
  return { directory: chosen[0], defaultNamespace: folderName.replace(/[^\w.]/g, '_') };
}

/** The `<RootNamespace>` of a project file, if it sets one. */
async function rootNamespace(projectFile: vscode.Uri): Promise<string | undefined> {
  try {
    const text = new TextDecoder('utf-8').decode(await vscode.workspace.fs.readFile(projectFile));
    return /<RootNamespace>\s*([^<\s]+)\s*<\/RootNamespace>/.exec(text)?.[1];
  } catch {
    return undefined;
  }
}

export async function createUseCaseJava(): Promise<void> {
  const root = await pickSourceRoot();
  if (!root) {
    return;
  }
  const packageName = await vscode.window.showInputBox({
    title: 'Package for UseCase.java',
    prompt: 'Java package the annotation is created in (empty for the default package)',
    placeHolder: 'com.example.app',
    validateInput: (value) =>
      value === '' || /^[A-Za-z_$][\w$]*(\.[A-Za-z_$][\w$]*)*$/.test(value)
        ? undefined
        : 'Not a valid Java package name',
  });
  if (packageName === undefined) {
    return;
  }

  const directory =
    packageName === ''
      ? root
      : vscode.Uri.joinPath(root, ...packageName.split('.'));
  const file = vscode.Uri.joinPath(directory, 'UseCase.java');

  try {
    await vscode.workspace.fs.stat(file);
    void vscode.window.showInformationMessage('UseCase.java already exists — opening it.');
  } catch {
    const header = packageName === '' ? '' : `package ${packageName};\n\n`;
    await vscode.workspace.fs.createDirectory(directory);
    await vscode.workspace.fs.writeFile(
      file,
      new TextEncoder().encode(header + USE_CASE_TEMPLATE),
    );
  }
  await vscode.window.showTextDocument(file);
}

async function pickSourceRoot(): Promise<vscode.Uri | undefined> {
  const candidates: { label: string; uri: vscode.Uri }[] = [];
  for (const folder of vscode.workspace.workspaceFolders ?? []) {
    for (const relative of ['src/test/java', 'src/main/java']) {
      const uri = vscode.Uri.joinPath(folder.uri, ...relative.split('/'));
      try {
        const stat = await vscode.workspace.fs.stat(uri);
        if (stat.type & vscode.FileType.Directory) {
          candidates.push({ label: `${folder.name}/${relative}`, uri });
        }
      } catch {
        // not a source root of this folder
      }
    }
  }

  const browseItem = { label: 'Choose folder…', uri: undefined as vscode.Uri | undefined };
  const picked = await vscode.window.showQuickPick([...candidates, browseItem], {
    title: 'Source root for UseCase.java',
  });
  if (!picked) {
    return undefined;
  }
  if (picked.uri) {
    return picked.uri;
  }
  const chosen = await vscode.window.showOpenDialog({
    canSelectFiles: false,
    canSelectFolders: true,
    canSelectMany: false,
    openLabel: 'Use as source root',
  });
  return chosen?.[0];
}
