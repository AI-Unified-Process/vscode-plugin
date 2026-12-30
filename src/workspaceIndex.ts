import * as vscode from 'vscode';
import {
  escapeRegExp,
  fileNameMatchesUseCase,
  findDeclaredDecisionId,
  findDeclaredUseCaseId,
  findTitleOffset,
  isMainScenarioLabel,
  isSpecFileName,
  isBusinessRuleId,
  MAIN_SCENARIO_HEADING,
  referenceMatches,
  scenarioPrefix,
  UseCaseReference,
} from './core/patterns';
import {
  COMMENT_FILE_EXTENSIONS,
  commentSyntaxFor,
  IGNORED_DIRECTORIES,
  isIgnoredPath,
  isTestSourcePath,
  scanUseCaseMarkers,
  UseCaseMarker,
} from './core/commentScan';
import { DecisionAnnotation, scanDecisionAnnotations } from './core/decisionScan';
import { isCSharpPath, isTestScanPath, JavaScanResult, JavaUseCaseAnnotation, scanTestSource } from './core/javaScan';
import { computeLineStarts, offsetToPosition } from './core/textPos';

interface SpecFileEntry {
  uri: vscode.Uri;
  nameWithoutExtension: string;
  content: string;
  declaredId?: string;
  /** Set when the file is an architecture decision record. */
  decisionId?: string;
}

interface JavaFileEntry {
  uri: vscode.Uri;
  scan: JavaScanResult;
  decisions: DecisionAnnotation[];
  lineStarts: number[];
}

interface MarkerFileEntry {
  uri: vscode.Uri;
  markers: UseCaseMarker[];
  lineStarts: number[];
  isTestSource: boolean;
}

/** A Use Case marker in a code comment, with everything needed to navigate to it. */
export interface ImplementationMarkerRef {
  marker: UseCaseMarker;
  location: vscode.Location;
}

/** A `@UseCase`-annotated test method, with everything needed to navigate to it. */
export interface TestMethodRef {
  uri: vscode.Uri;
  annotation: JavaUseCaseAnnotation;
  className?: string;
  location: vscode.Location;
  idRange: vscode.Range;
}

/** An architecture test: a field, method or class marked `@ArchitectureDecision`. */
export interface ArchitectureTestRef {
  name: string;
  className?: string;
  location: vscode.Location;
}

export interface TestClassRef {
  uri: vscode.Uri;
  className: string;
  location: vscode.Location;
}

/**
 * In-memory index of the workspace's Markdown Use Case specs,
 * `@UseCase`-annotated Java files and the Use Case markers in code comments of
 * any language. Mirrors the IntelliJ plugin's
 * `UseCaseIndex`; for typical AI Unified Process repos the full scan is fast because the
 * spec folder is small, so all lookups run against cached file contents.
 */
export class WorkspaceIndex implements vscode.Disposable {
  private readonly specs = new Map<string, SpecFileEntry>();
  private readonly javas = new Map<string, JavaFileEntry>();
  /** Only the files that carry markers; code files are not kept in memory. */
  private readonly markerFiles = new Map<string, MarkerFileEntry>();
  private readonly disposables: vscode.Disposable[] = [];
  private readonly changeEmitter = new vscode.EventEmitter<void>();
  private changeTimer: NodeJS.Timeout | undefined;
  private ready: Promise<void> | undefined;

  /** Fires (debounced) after any indexed file changes. */
  readonly onDidChange = this.changeEmitter.event;

  constructor() {
    const watcher = vscode.workspace.createFileSystemWatcher(
      `**/*.{md,${COMMENT_FILE_EXTENSIONS.join(',')}}`,
    );
    watcher.onDidCreate((uri) => void this.refreshFromDisk(uri));
    watcher.onDidChange((uri) => void this.refreshFromDisk(uri));
    watcher.onDidDelete((uri) => this.remove(uri));
    this.disposables.push(
      watcher,
      vscode.workspace.onDidChangeTextDocument((event) => this.refreshFromDocument(event.document)),
      vscode.workspace.onDidOpenTextDocument((document) => this.refreshFromDocument(document)),
    );
  }

  ensureReady(): Promise<void> {
    this.ready ??= this.scanWorkspace();
    return this.ready;
  }

  dispose(): void {
    this.disposables.forEach((d) => d.dispose());
    this.changeEmitter.dispose();
    if (this.changeTimer) {
      clearTimeout(this.changeTimer);
    }
  }

  private async scanWorkspace(): Promise<void> {
    const codeFileExtensions = COMMENT_FILE_EXTENSIONS.filter((extension) => extension !== 'java');
    const [mdFiles, javaFiles, codeFiles] = await Promise.all([
      vscode.workspace.findFiles('**/*.md'),
      vscode.workspace.findFiles('**/*.java'),
      vscode.workspace.findFiles(
        `**/*.{${codeFileExtensions.join(',')}}`,
        `**/{${IGNORED_DIRECTORIES.join(',')}}/**`,
      ),
    ]);
    await Promise.all(
      [...mdFiles, ...javaFiles, ...codeFiles].map((uri) => this.refreshFromDisk(uri, false)),
    );
    // Dirty editors win over disk state.
    for (const document of vscode.workspace.textDocuments) {
      this.refreshFromDocument(document, false);
    }
    this.fireChanged();
  }

  private async refreshFromDisk(uri: vscode.Uri, notify = true): Promise<void> {
    const open = vscode.workspace.textDocuments.find(
      (d) => d.uri.toString() === uri.toString() && d.isDirty,
    );
    if (open) {
      return; // the buffer is ahead of the disk
    }
    let text: string;
    try {
      text = new TextDecoder('utf-8').decode(await vscode.workspace.fs.readFile(uri));
    } catch {
      this.remove(uri);
      return;
    }
    this.update(uri, text, notify);
  }

  private refreshFromDocument(document: vscode.TextDocument, notify = true): void {
    if (document.uri.scheme !== 'file') {
      return;
    }
    this.update(document.uri, document.getText(), notify);
  }

  private update(uri: vscode.Uri, text: string, notify: boolean): void {
    const path = uri.path;
    const fileName = path.slice(path.lastIndexOf('/') + 1);
    const markersChanged = this.updateMarkers(uri, fileName, text);
    if (path.endsWith('.md')) {
      const nameWithoutExtension = fileName.replace(/\.md$/, '');
      this.specs.set(uri.toString(), {
        uri,
        nameWithoutExtension,
        content: text,
        declaredId: findDeclaredUseCaseId(text),
        decisionId: findDeclaredDecisionId(nameWithoutExtension, text),
      });
    } else if (
      isTestScanPath(path) &&
      // Generated C# below bin/ and obj/ is never a test.
      !(isCSharpPath(path) && isIgnoredPath(vscode.workspace.asRelativePath(uri, false)))
    ) {
      this.javas.set(uri.toString(), {
        uri,
        scan: scanTestSource(path, text),
        decisions: scanDecisionAnnotations(path, text),
        lineStarts: computeLineStarts(text),
      });
    } else if (!markersChanged) {
      return;
    }
    if (notify) {
      this.fireChanged();
    }
  }

  /** Re-reads the markers of a file; true if it has, or had, any. */
  private updateMarkers(uri: vscode.Uri, fileName: string, text: string): boolean {
    const key = uri.toString();
    const relativePath = vscode.workspace.asRelativePath(uri, false);
    const syntax = isIgnoredPath(relativePath) ? undefined : commentSyntaxFor(fileName);
    const markers = syntax ? scanUseCaseMarkers(text, syntax) : [];
    if (markers.length === 0) {
      return this.markerFiles.delete(key);
    }
    this.markerFiles.set(key, {
      uri,
      markers,
      lineStarts: computeLineStarts(text),
      isTestSource: isTestSourcePath(relativePath),
    });
    return true;
  }

  private remove(uri: vscode.Uri): void {
    const key = uri.toString();
    const removed = [this.specs, this.javas, this.markerFiles].map((files) => files.delete(key));
    if (removed.includes(true)) {
      this.fireChanged();
    }
  }

  private fireChanged(): void {
    if (this.changeTimer) {
      clearTimeout(this.changeTimer);
    }
    this.changeTimer = setTimeout(() => this.changeEmitter.fire(), 250);
  }

  // ---- spec queries -------------------------------------------------------

  /** All Markdown files declaring the given Use Case ID (by name or body). */
  specFilesFor(useCaseId: string): SpecFileEntry[] {
    const result: SpecFileEntry[] = [];
    for (const entry of this.specs.values()) {
      if (
        fileNameMatchesUseCase(entry.nameWithoutExtension, useCaseId) ||
        entry.declaredId === useCaseId
      ) {
        result.push(entry);
      }
    }
    return result;
  }

  declaredUseCaseId(uri: vscode.Uri): string | undefined {
    return this.specs.get(uri.toString())?.declaredId;
  }

  hasAnyUseCaseSpec(): boolean {
    for (const entry of this.specs.values()) {
      if (isSpecFileName(entry.nameWithoutExtension) || entry.declaredId !== undefined) {
        return true;
      }
    }
    return false;
  }

  /** True if the workspace has at least one Java file. */
  hasJavaFiles(): boolean {
    for (const key of this.javas.keys()) {
      if (key.endsWith('.java')) {
        return true;
      }
    }
    return false;
  }

  hasUseCaseAnnotationType(): boolean {
    for (const entry of this.javas.values()) {
      if (entry.scan.hasAnnotationType) {
        return true;
      }
    }
    return false;
  }

  /**
   * The location in the spec(s) of the scenario heading: the main-scenario
   * heading when [scenarioCode] is undefined, else the `### A1: …` /
   * `### 3a. …` heading with that code.
   */
  scenarioLocation(useCaseId: string, scenarioCode: string | undefined): vscode.Location | undefined {
    const pattern =
      scenarioCode === undefined
        ? MAIN_SCENARIO_HEADING
        : new RegExp(`^#{1,6}\\s+${escapeRegExp(scenarioCode)}\\b`, 'i');
    return this.findSpecLine(useCaseId, pattern);
  }

  /** The location of a `### BR-XXX` heading or `- **BR-XXX:** …` bullet. */
  businessRuleLocation(useCaseId: string, businessRuleId: string): vscode.Location | undefined {
    const pattern = new RegExp(`^(?:#{1,6}\\s+|\\s*[-*]\\s+\\*\\*)${escapeRegExp(businessRuleId)}\\b`);
    return this.findSpecLine(useCaseId, pattern);
  }

  /**
   * The spec locations an `@UseCase` annotation "points at": the scenario
   * heading plus one location per business rule. Falls back to the top of the
   * spec file when no heading matches.
   */
  specTargetsForAnnotation(annotation: JavaUseCaseAnnotation): vscode.Location[] {
    const useCaseId = annotation.id;
    if (!useCaseId) {
      return [];
    }
    const scenario = annotation.scenario;
    const scenarioCode =
      scenario && scenario.trim() !== '' && !isMainScenarioLabel(scenario)
        ? scenarioPrefix(scenario)
        : undefined;

    const targets: vscode.Location[] = [];
    const scenarioTarget = this.scenarioLocation(useCaseId, scenarioCode);
    if (scenarioTarget) {
      targets.push(scenarioTarget);
    }
    for (const rule of annotation.businessRules) {
      const target = this.businessRuleLocation(useCaseId, rule.value);
      if (target) {
        targets.push(target);
      }
    }
    if (targets.length === 0) {
      for (const spec of this.specFilesFor(useCaseId)) {
        targets.push(new vscode.Location(spec.uri, new vscode.Position(0, 0)));
      }
    }
    return dedupeLocations(targets);
  }

  /**
   * The spec locations of comment references: the rule or flow each one names,
   * falling back to the spec file(s) when that site does not exist.
   */
  specTargetsForReferences(references: UseCaseReference[]): vscode.Location[] {
    return dedupeLocations(references.flatMap((reference) => this.specTargetsForReference(reference)));
  }

  private specTargetsForReference({ useCaseId, qualifier }: UseCaseReference): vscode.Location[] {
    const site =
      qualifier === undefined
        ? undefined
        : isBusinessRuleId(qualifier)
          ? this.businessRuleLocation(useCaseId, qualifier)
          : this.scenarioLocation(useCaseId, qualifier);
    if (site) {
      return [site];
    }
    return this.specFilesFor(useCaseId).map(
      (spec) => new vscode.Location(spec.uri, new vscode.Position(0, 0)),
    );
  }

  private findSpecLine(useCaseId: string, pattern: RegExp): vscode.Location | undefined {
    for (const spec of this.specFilesFor(useCaseId)) {
      const lines = spec.content.split('\n');
      for (let i = 0; i < lines.length; i++) {
        if (pattern.test(lines[i].replace(/\r$/, ''))) {
          return new vscode.Location(spec.uri, new vscode.Position(i, 0));
        }
      }
    }
    return undefined;
  }

  // ---- architecture decision queries --------------------------------------

  /** The ID of the ADR a Markdown file holds, or undefined for any other file. */
  decisionIdOf(uri: vscode.Uri): string | undefined {
    return this.specs.get(uri.toString())?.decisionId;
  }

  /** The title line of the ADR(s) with the given ID. */
  decisionLocations(decisionId: string): vscode.Location[] {
    return [...this.specs.values()]
      .filter((entry) => entry.decisionId === decisionId)
      .map((entry) => {
        const lineStarts = computeLineStarts(entry.content);
        return new vscode.Location(
          entry.uri,
          toPosition({ lineStarts }, findTitleOffset(entry.content) ?? 0),
        );
      });
  }

  /** The fields, methods and classes marked with the ID of the ADR. */
  architectureTestsFor(decisionId: string): ArchitectureTestRef[] {
    return [...this.javas.values()]
      .sort((a, b) => a.uri.path.localeCompare(b.uri.path))
      .flatMap((entry) =>
        entry.decisions
          .filter(({ decisions }) => decisions.some((decision) => decision.value === decisionId))
          .map((annotation) => ({
            name: annotation.targetName ?? '(architecture test)',
            className: entry.scan.className,
            location: new vscode.Location(entry.uri, toPosition(entry, annotation.targetStart)),
          })),
      );
  }

  // ---- implementation marker queries --------------------------------------

  /**
   * The Use Case markers in the comments of the workspace, test sources
   * excluded (tests link through `@UseCase`). With a [qualifier] only the
   * markers of that rule or flow, without one every marker of the Use Case.
   */
  implementationMarkers(useCaseId: string, qualifier?: string): ImplementationMarkerRef[] {
    const files = [...this.markerFiles.values()]
      .filter((file) => !file.isTestSource)
      .sort((a, b) => a.uri.path.localeCompare(b.uri.path));
    return files.flatMap((file) =>
      file.markers
        .filter((marker) => referenceMatches(marker.reference, useCaseId, qualifier))
        .map((marker) => ({
          marker,
          location: new vscode.Location(
            file.uri,
            new vscode.Range(toPosition(file, marker.start), toPosition(file, marker.end)),
          ),
        })),
    );
  }

  // ---- test method queries ------------------------------------------------

  /** All test methods annotated with `@UseCase(id = useCaseId)`. */
  testMethodsFor(useCaseId: string): TestMethodRef[] {
    return this.testMethodsMatching(useCaseId, () => true);
  }

  /**
   * Test methods for the Main Success Scenario of a UC: those whose `scenario`
   * attribute is missing, blank, one of the accepted main-flow labels, or not
   * an alternative-flow code.
   */
  testMethodsForMainScenario(useCaseId: string): TestMethodRef[] {
    return this.testMethodsMatching(useCaseId, (annotation) => {
      const scenario = annotation.scenario;
      return (
        !scenario ||
        scenario.trim() === '' ||
        isMainScenarioLabel(scenario) ||
        scenarioPrefix(scenario) === undefined
      );
    });
  }

  /** Test methods whose `scenario` attribute starts with the given code (`A1`, `3a`). */
  testMethodsForScenario(useCaseId: string, scenarioCode: string): TestMethodRef[] {
    return this.testMethodsMatching(useCaseId, (annotation) => {
      const scenario = annotation.scenario;
      if (!scenario) {
        return false;
      }
      return scenarioPrefix(scenario)?.toLowerCase() === scenarioCode.toLowerCase();
    });
  }

  /**
   * Test methods scoped to a specific Use Case that reference the given
   * Business Rule ID via the `businessRules` attribute. BR ids are only unique
   * within a Use Case, so callers must disambiguate by UC.
   */
  testMethodsForBusinessRule(useCaseId: string, businessRuleId: string): TestMethodRef[] {
    return this.testMethodsMatching(useCaseId, (annotation) =>
      annotation.businessRules.some((rule) => rule.value === businessRuleId),
    );
  }

  /** Distinct test classes containing at least one `@UseCase(id = useCaseId)` method. */
  testClassesFor(useCaseId: string): TestClassRef[] {
    const byKey = new Map<string, TestClassRef>();
    for (const entry of this.javas.values()) {
      if (!entry.scan.className) {
        continue;
      }
      if (!entry.scan.annotations.some((annotation) => annotation.id === useCaseId)) {
        continue;
      }
      const position = toPosition(entry, entry.scan.classNameStart);
      byKey.set(entry.uri.toString(), {
        uri: entry.uri,
        className: entry.scan.className,
        location: new vscode.Location(entry.uri, position),
      });
    }
    return [...byKey.values()];
  }

  /** The scan result for a Java or C# file, if it is indexed. */
  javaScanFor(uri: vscode.Uri): { scan: JavaScanResult; lineStarts: number[] } | undefined {
    return this.javas.get(uri.toString());
  }

  /** All indexed Java and C# files (for workspace-wide diagnostics). */
  allJavaFiles(): { uri: vscode.Uri; scan: JavaScanResult; lineStarts: number[] }[] {
    return [...this.javas.values()];
  }

  private testMethodsMatching(
    useCaseId: string,
    extra: (annotation: JavaUseCaseAnnotation) => boolean,
  ): TestMethodRef[] {
    const result: TestMethodRef[] = [];
    for (const entry of this.javas.values()) {
      for (const annotation of entry.scan.annotations) {
        if (annotation.id !== useCaseId || !extra(annotation)) {
          continue;
        }
        result.push({
          uri: entry.uri,
          annotation,
          className: entry.scan.className,
          location: new vscode.Location(entry.uri, toPosition(entry, annotation.methodNameStart)),
          idRange: new vscode.Range(
            toPosition(entry, annotation.idStart),
            toPosition(entry, annotation.idEnd),
          ),
        });
      }
    }
    return result;
  }
}

function toPosition(entry: { lineStarts: number[] }, offset: number): vscode.Position {
  const { line, character } = offsetToPosition(entry.lineStarts, offset);
  return new vscode.Position(line, character);
}

function dedupeLocations(locations: vscode.Location[]): vscode.Location[] {
  const seen = new Set<string>();
  return locations.filter((location) => {
    const key = `${location.uri.toString()}:${location.range.start.line}:${location.range.start.character}`;
    return seen.has(key) ? false : (seen.add(key), true);
  });
}
