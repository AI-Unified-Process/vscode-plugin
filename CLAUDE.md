# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project

VS Code extension (TypeScript) that adds CodeLens/Definition/Reference navigation between `@UseCase`-annotated Java
test methods and their Markdown specs in AI Unified Process projects, plus a live activity diagram webview.
It is the VS Code port of the sibling `../intellij-plugin` and must stay behaviour-compatible with it — the two
plugins share the AI Unified Process convention contract.

## Common commands

```bash
npm install          # once
npm run check        # tsc --noEmit
npm run build        # type-check + esbuild bundle to dist/extension.js and the BPMN webviews to media/ (also copies mermaid.min.js to media/)
npm test             # vitest unit tests (src/core/*.test.ts)
npm run watch        # esbuild watch mode (use with F5 / Run Extension)
npm run package      # build + vsce package -> aiup-navigator-<version>.vsix
```

## Architecture

Two layers, split so the convention logic stays unit-testable without a VS Code host:

- **`src/core/`** — pure TypeScript, no `vscode` imports, covered by vitest:
    - `patterns.ts`: the AI Unified Process convention contract (ID shapes, spec file names, heading regexes), ported 1:1 from the
      IntelliJ plugin's `UseCaseIndex`. Every component parses specs through these shared patterns — keep it that way.
    - `specSites.ts`: classifies a Markdown line into the five navigation sites (UC-ID line, BR site, H1 title,
      main-scenario heading, alt-flow heading) in the same precedence order as the IntelliJ line marker provider.
    - `activityDiagram.ts`: lenient spec reader + diagram generators (PlantUML for export, Mermaid for the webview).
      Ported from the IntelliJ `ActivityDiagram`; its tests are ported from `ActivityDiagramTest` — behaviour changes
      must be mirrored in the IntelliJ plugin.
    - `javaScan.ts`: regex-based `@UseCase` scanner (VS Code has no Java PSI). Handles balanced parens, string
      escapes, and skips sibling annotations to find the annotated method name. Also scans the C# attribute
      `[UseCase("UC-XXX", Scenario = …, BusinessRules = [...])]` of .NET tests (`scanCSharpSource`, chosen by
      `scanTestSource` for `*.cs`), skipping the other attribute sections (`[Fact]`, `[InlineData(…)]`).
    - `decisionScan.ts`: scanner for the marker of architecture tests, `@ArchitectureDecision("ADR-XXX")` /
      `[ArchitectureDecision("ADR-XXX")]` (aiup-core skill `architecture-test`). The marker sits on fields and classes
      too, so it finds the annotated declaration itself instead of using the method search of `javaScan.ts`.
    - `openQuestions.ts`: the open questions file of the aiup-core skill `open-questions`, ported from the studio
      (UC-059 / UC-060): `OpenQuestionsDocument` reads and writes it (an unchanged question is written back
      verbatim), plus validation, table order and filters, and `SpecificationElements` read from the Markdown of
      `docs/`. Self-contained (no imports) because the IntelliJ plugin bundles an identical copy as
      `bpmn-editor/src/open-questions/openQuestionsModel.ts` — keep the two in sync.
    - `commentScan.ts`: comment scanner per file extension (VS Code has no PSI comments), finds the Use Case markers of
      the implementation (`// UC-XXX BR-YYY: …`) through `locateUseCaseReferences` in `patterns.ts`. Also decides by
      workspace-relative path what counts as a test source (the stand-in for IntelliJ's test scope) or build output.
- **`src/`** — the VS Code layer:
    - `workspaceIndex.ts`: in-memory index of all `.md`/`.java` files and the comment markers of code files, kept fresh by a `FileSystemWatcher` plus
      `onDidChangeTextDocument` (dirty buffers win over disk). All queries (`testMethodsFor*`, `specFilesFor`,
      `scenarioLocation`, …) mirror the IntelliJ `UseCaseIndex` API.
    - `providers.ts`: CodeLens + Definition + Reference providers for Java, Markdown and code comments.
      `specSiteTargets` is the single resolution point for Markdown sites so all three providers stay in sync;
      `implementationSite` (`specSites.ts`) is the same for the spec-to-marker lens, a port of the IntelliJ
      `SpecToImplementationLineMarkerProvider`. The index keeps only the markers of code files, not their text.
    - `decisionProviders.ts`: CodeLens + Definition + Reference providers between ADRs and architecture tests, a port of
      the IntelliJ `DecisionLineMarkerProviders.kt`. An ADR's only site is its H1 title.
    - `diagnostics.ts`: the "Use Case ID has no matching spec" inspection.
    - `diagramView.ts`: the `aiup.diagram` webview view; renders Mermaid from a bundled `media/mermaid.min.js`
      (copied from node_modules by `esbuild.mjs` — never committed).
    - `scaffold.ts`: one-time "Create UseCase.java" / "Create UseCaseAttribute.cs" offer (the latter when the
      workspace has a `*.csproj`) + the two commands. The C# template is the attribute shape of the aiup-blazor-dotnet
      test skills — keep them in line.
    - `bpmnEditor.ts`: the `aiup.bpmnEditor` custom text editor for `*.bpmn` — the bpmn-js modeler + properties
      panel of the AI Unified Process Studio, ported from the IntelliJ `BpmnFileEditor`. The webview posts
      `changed {xml}`, which replaces the document text; document edits are pushed back as `setXml` (debounced).
      Undo/redo belong to the text document: the webview stops bpmn-js from handling the undo/redo keys. SVG/PNG
      export (`aiup.exportBpmnSvg` / `aiup.exportBpmnPng`) asks the webview (`export {id, format}`). An activity
      whose name starts with a Use Case ID (`ACTIVITY_USE_CASE_REF`, imported by the webview from `patterns.ts`)
      gets an "Open use case" context pad entry (a click in the read-only viewer); the webview posts
      `openUseCase {id}` and the extension opens the spec via `specFilesFor`.
    - `openQuestionsEditor.ts`: the `aiup.openQuestionsEditor` custom text editor for `**/open_questions.md`. On
      `ready` it sends `init {text, readOnly, user, files, layout}` — `user` is Git's `user.name`, `files` every Markdown
      file below the folder of the open questions file (open documents win over the disk), refreshed as `setFiles`.
      The webview posts `changed {text}`, which replaces the document text; document edits are pushed back as
      `setText` (debounced). `open {path, line}` opens the file of an element (path is a URI), `openAsText` reopens
      the file in the text editor. `layout {layout}` (`horizontal` | `vertical`, the switch in the toolbar) is
      remembered in `globalState` and sent as `setLayout` to the other open editors. The command `aiup.openQuestions` finds or creates `docs/open_questions.md`.
- **`webview/`** — browser code bundled by `esbuild.mjs` into `media/` (never committed), type-checked with its own
  `webview/tsconfig.json` (DOM lib):
    - `bpmnEditor.ts` + `bpmnEditor.css` → `media/bpmn-editor.{js,css}`: the editor webview.
    - `bpmnPreview.ts` → `media/bpmn-preview.js`, contributed as `markdown.previewScripts`: hides every
      `pre > code.language-bpmn` of the Markdown preview and renders the diagram after it, re-inserted on every
      `vscode.markdown.updateContent` from a source-keyed cache. Same script as the IntelliJ plugin's
      `bpmn-editor/src/preview.ts` apart from the update hook — keep them in sync, and keep the bpmn-js versions
      in line with the studio.
    - `openQuestionsView.ts` + `openQuestionsEditor.css` (+ the entry `openQuestionsEditor.ts`) →
      `media/open-questions-editor.{js,css}`: the open questions editor — toolbar with filters, table, detail
      editor, in-page confirmations (never `alert`/`confirm`). `openQuestionsModel.ts` re-exports
      `src/core/openQuestions.ts`. The view and the stylesheet are identical in the IntelliJ plugin
      (`bpmn-editor/src/open-questions/`), which only has its own entry `main.ts` — keep them in sync.

## Convention contract with consumer projects

Same as the IntelliJ plugin (see `../intellij-plugin/CLAUDE.md`): annotation type `UseCase` with `id` / `scenario` /
`businessRules`; IDs `UC-XXX` or `SUC-XXX` / `BUC-XXX`; specs matched by file name, `**Use Case ID:**` body line, or
H1 title; business rules as `### BR-XXX` headings or `- **BR-XXX:** …` bullets; main flow headings in English and
German; alt flows coded `A1` or step-coded `3a`; ADRs matched by `ADR-XXX` at the start of the file name or H1 title and
named by `ArchitectureDecision` on fields, methods or classes. When changing any pattern, change it in `src/core/patterns.ts` only
and mirror the change in the IntelliJ plugin's `UseCaseIndex` (`ArchitectureDecisionIndex` for the ADR patterns).
