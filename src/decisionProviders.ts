import * as vscode from 'vscode';
import { DecisionAnnotation, scanDecisionAnnotations } from './core/decisionScan';
import { findTitleOffset } from './core/patterns';
import { countLabel, NavigationTarget, OPEN_LOCATIONS_COMMAND, specTargets } from './providers';
import { WorkspaceIndex } from './workspaceIndex';

/**
 * Navigation between architecture decision records (ADRs) and the architecture
 * tests marked `@ArchitectureDecision("ADR-XXX")` (Java) or
 * `[ArchitectureDecision("ADR-XXX")]` (C#), in both directions.
 */

function annotationsIn(document: vscode.TextDocument): DecisionAnnotation[] {
  return scanDecisionAnnotations(document.uri.path, document.getText());
}

function idsOf(annotation: DecisionAnnotation): string[] {
  return [...new Set(annotation.decisions.map((decision) => decision.value))];
}

function testTargets(index: WorkspaceIndex, decisionId: string): NavigationTarget[] {
  return index.architectureTestsFor(decisionId).map(({ name, className, location }) => ({
    location,
    label: name,
    description: className === name ? undefined : className,
  }));
}

// ---- architecture test side -----------------------------------------------

export class ArchitectureTestCodeLensProvider implements vscode.CodeLensProvider {
  readonly onDidChangeCodeLenses: vscode.Event<void>;

  constructor(private readonly index: WorkspaceIndex) {
    this.onDidChangeCodeLenses = index.onDidChange;
  }

  async provideCodeLenses(document: vscode.TextDocument): Promise<vscode.CodeLens[]> {
    await this.index.ensureReady();
    const lenses: vscode.CodeLens[] = [];
    for (const annotation of annotationsIn(document)) {
      const found = idsOf(annotation).filter((id) => this.index.decisionLocations(id).length > 0);
      if (found.length === 0) {
        continue;
      }
      const position = document.positionAt(annotation.start);
      const targets = found.flatMap((id) => this.index.decisionLocations(id));
      const labels = found.join(', ');
      lenses.push(
        new vscode.CodeLens(new vscode.Range(position, position), {
          title: `Decision: ${labels}`,
          command: OPEN_LOCATIONS_COMMAND,
          arguments: [specTargets(targets), `Decision ${labels}`],
        }),
      );
    }
    return lenses;
  }
}

export class ArchitectureTestNavigationProvider
  implements vscode.DefinitionProvider, vscode.ReferenceProvider
{
  constructor(private readonly index: WorkspaceIndex) {}

  async provideDefinition(
    document: vscode.TextDocument,
    position: vscode.Position,
  ): Promise<vscode.Location[]> {
    await this.index.ensureReady();
    return decisionIdsAt(document, position).flatMap((id) => this.index.decisionLocations(id));
  }

  /** The ADR, and every architecture test that carries its ID. */
  async provideReferences(
    document: vscode.TextDocument,
    position: vscode.Position,
  ): Promise<vscode.Location[]> {
    await this.index.ensureReady();
    return decisionIdsAt(document, position).flatMap((id) => [
      ...this.index.decisionLocations(id),
      ...testTargets(this.index, id).map((target) => target.location),
    ]);
  }
}

/** The ID under the cursor, or every ID of the annotation when the cursor is on none of them. */
function decisionIdsAt(document: vscode.TextDocument, position: vscode.Position): string[] {
  const offset = document.offsetAt(position);
  const annotation = annotationsIn(document).find((a) => offset >= a.start && offset <= a.end);
  if (!annotation) {
    return [];
  }
  const decision = annotation.decisions.find((d) => offset >= d.start - 1 && offset <= d.end + 1);
  return decision ? [decision.value] : idsOf(annotation);
}

// ---- ADR side -------------------------------------------------------------

export class DecisionCodeLensProvider implements vscode.CodeLensProvider {
  readonly onDidChangeCodeLenses: vscode.Event<void>;

  constructor(private readonly index: WorkspaceIndex) {
    this.onDidChangeCodeLenses = index.onDidChange;
  }

  async provideCodeLenses(document: vscode.TextDocument): Promise<vscode.CodeLens[]> {
    await this.index.ensureReady();
    const decisionId = this.index.decisionIdOf(document.uri);
    const line = titleLine(document);
    const targets = decisionId ? testTargets(this.index, decisionId) : [];
    if (line === undefined || targets.length === 0) {
      return [];
    }
    return [
      new vscode.CodeLens(new vscode.Range(line, 0, line, 0), {
        title: countLabel(targets.length, 'architecture test'),
        command: OPEN_LOCATIONS_COMMAND,
        arguments: [targets, `Architecture tests for ${decisionId}`],
      }),
    ];
  }
}

export class DecisionNavigationProvider
  implements vscode.DefinitionProvider, vscode.ReferenceProvider
{
  constructor(private readonly index: WorkspaceIndex) {}

  provideDefinition(
    document: vscode.TextDocument,
    position: vscode.Position,
  ): Promise<vscode.Location[]> {
    return this.testsAt(document, position);
  }

  provideReferences(
    document: vscode.TextDocument,
    position: vscode.Position,
  ): Promise<vscode.Location[]> {
    return this.testsAt(document, position);
  }

  private async testsAt(
    document: vscode.TextDocument,
    position: vscode.Position,
  ): Promise<vscode.Location[]> {
    await this.index.ensureReady();
    const decisionId = this.index.decisionIdOf(document.uri);
    if (!decisionId || position.line !== titleLine(document)) {
      return [];
    }
    return testTargets(this.index, decisionId).map((target) => target.location);
  }
}

function titleLine(document: vscode.TextDocument): number | undefined {
  const offset = findTitleOffset(document.getText());
  return offset === undefined ? undefined : document.positionAt(offset).line;
}
