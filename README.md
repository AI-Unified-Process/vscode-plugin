# AI Unified Process Navigator for VS Code

VS Code extension to navigate between `@UseCase`-annotated Java test methods and their Markdown specs in
[AI Unified Process](https://unifiedprocess.ai) projects — with a live activity diagram of the
Use Case spec you are editing.

This is the VS Code port of the [AI Unified Process IntelliJ plugin](https://github.com/AI-Unified-Process/intellij-plugin)
and follows the same conventions.

## Setup

The extension expects the workspace to define a Java annotation type named `UseCase`. It is looked up by short name,
so any package works. The canonical shape is:

```java
@Target(ElementType.METHOD)
@Retention(RetentionPolicy.RUNTIME)
@Documented
public @interface UseCase {
    String id();

    String scenario() default "Main Success Scenario";

    String[] businessRules() default {};
}
```

.NET test projects use a C# attribute named `UseCase` / `UseCaseAttribute` instead (as created by the
aiup-blazor-dotnet test skills); the id is the first argument, `Scenario` and `BusinessRules` work like their Java
counterparts (`BusinessRules` as collection expression `["BR-005"]`, `new[] { "BR-005" }` or a single string):

```csharp
[Fact]
[UseCase("UC-002", Scenario = "A6: Keine Berechtigung", BusinessRules = ["BR-005"], Requirements = ["C-001"])]
public async Task RejectsWithoutPermission() { … }
```

Architecture tests link to architecture decision records (ADRs) through an annotation named `ArchitectureDecision`, or
the C# attribute `ArchitectureDecision` / `ArchitectureDecisionAttribute`. The aiup-core skill `/architecture-test`
creates it in this shape; it is also looked up by short name:

```java
@Target({ElementType.TYPE, ElementType.FIELD, ElementType.METHOD})
@Retention(RetentionPolicy.RUNTIME)
@Documented
public @interface ArchitectureDecision {
    String[] value();
}
```

When the extension opens a workspace that contains Markdown Use Case specs but no `UseCase` annotation type, it shows
a one-time notification with a **Create UseCase.java** action: pick a source root and a package and the file is
scaffolded for you (also available any time via the **AI Unified Process: Create UseCase.java Annotation** command).
In a workspace with `*.csproj` files it offers **Create UseCaseAttribute.cs** instead (both in a mixed workspace): pick
a project (test projects first) and confirm the namespace (its `<RootNamespace>` or project name), and
`Traceability/UseCaseAttribute.cs` is created with the attribute shape of the aiup-blazor-dotnet test skills (also via **AI Unified Process: Create
UseCaseAttribute.cs (.NET)**).

## Features

### Activity diagram view

The **Diagram** view (AI Unified Process icon in the activity bar — drag it into the secondary side bar for the
IntelliJ-style layout) shows a live activity diagram of the Use Case spec in the active editor: the main flow forms
the numbered spine, and every Alternative Flow branches at the step its trigger references (e.g. `(Schritt 3)` /
`(step 3)`) and rejoins the flow after its own steps. The diagram updates as you type (debounced) and is rendered
entirely locally with a bundled Mermaid build — no external rendering service, the spec content never leaves the
editor. **AI Unified Process: Copy PlantUML Source** copies the equivalent PlantUML activity diagram to the clipboard.

Both English and German spec styles are recognised: `## Main Success Scenario` / `## Hauptszenario` /
`## Hauptablauf` for the main flow, and `## Alternative Flows` / `## Alternativszenarien` / `## Alternativabläufe`
for the alternative flows. Flow headings may carry a label (`### A1: …`, branching at the step the `**Trigger:**`
references) or a step code in the German style (`### 3a. Keine Treffer gefunden`, branching directly at step 3).
Sub-bullets under a numbered step are treated as detail and kept out of the step's diagram node.

### PlantUML preview

Open any `.puml` file (also `.plantuml`, `.pu`, `.iuml`, `.wsd`) and use the preview icon in the editor title bar or
**AI Unified Process: Open PlantUML Preview to the Side** — the Use Case diagram (`docs/use_cases.puml`) renders next
to the source and re-renders as you type. The preview zooms (buttons, `Ctrl`/`Cmd` + scroll), pans by dragging, and
shows every `@startuml` block of the file, so multi-diagram files render in full.

Rendering is local by default: the preview pipes the diagram through `plantuml` on the `PATH`, or through
`java -jar` when **`aiup.plantuml.jarPath`** points at a `plantuml.jar`. Relative `!include` paths resolve against the
file's own directory. If no local PlantUML is installed, the preview offers — once, and only after you confirm — to
render on the PlantUML server configured in **`aiup.plantuml.server`**; that sends the diagram source to that server.
**`aiup.plantuml.renderer`** (`auto` / `local` / `server`) pins the choice.

### BPMN editor

`.bpmn` files (BPMN 2.0 process models) open in the same bpmn-js modeler the AI Unified Process Studio and the
IntelliJ plugin use: palette and canvas next to the properties panel of the selected element. Elements the palette
does not show — user, service and script tasks, typed events, subprocesses and every other BPMN element — come from
the searchable "Create element" menu (the palette's "…" entry, key N) or, attached to the selected element, from
"Append element" in its context pad (key A). The XML stays available
through **Reopen Editor With… → Text Editor**; both edit the same document, so an edit in the diagram is an ordinary
change of the file (undo and redo go through VS Code), and an edit of the XML is picked up by the diagram. Opening a
file imports it unchanged — it is only rewritten once you edit the diagram. The editor runs from files bundled with
the extension; nothing is loaded from the network.

The editor title bar zooms the diagram in and out and fits it to the editor (`Ctrl`/`Cmd` + scroll and pinch zoom as
well), collapses the properties panel to give the diagram the full width (and shows it again — the choice is remembered
and applies to every BPMN editor, as in the IntelliJ plugin), and exports the shown diagram, unsaved edits included, as **SVG** or as **PNG** (twice the size, on
white).

An activity whose name starts with a Use Case ID — `UC-004 Find Owners by Last Name`, `UC-001: Kunde suchen`, or the
`SUC-`/`BUC-` variants — links to its spec: select it and click **Open use case** in its context pad (in the read-only
viewer, click the activity). If several specs match, a quick pick opens.

In the Markdown preview, ` ```bpmn ` code fences holding BPMN 2.0 XML are shown as read-only diagrams instead of code;
a fence that cannot be displayed shows the cause. The Markdown source is not touched.

### Open questions editor

`open_questions.md`, the log of open questions about the specification that the aiup-core skill `open-questions` keeps,
opens in the open questions editor of the AI Unified Process Studio instead of as raw Markdown:

- a **table** of the questions (ID, Element, Question, Blocking, Status, Raised by, Assigned to), blocking and Open
  questions first; a click on a column header sorts by it, the third click returns to the default order
- **filters** for status (Open by default, several or all), blocking, use case (its steps, alternative flows, business
  rules and the requirements its `**Requirements:**` line links), assignee and a full-text search
- a **detail editor** for the selected question: question, element, status, blocking, assignee, description and
  assumption. **New Question** takes the next free `OQ-XXX` id and your Git `user.name` with today's date as
  *Raised by*
- **answering** (*Answer*, *Confirm Assumption*): the answer is kept as one paragraph, *Answered by* is set to you
  and today, the status becomes *Answered* — never *Resolved*, which is set once the answer is in the specification
- the status changes the skill allows (Open → Withdrawn, Answered → Resolved / Withdrawn / Open, Withdrawn → Open),
  with the fields each status asks for; reopening asks before it drops the answer and the reason
- the **element** field offers every use case, step, alternative flow, business rule, requirement, glossary term
  and entity found in the Markdown files next to `open_questions.md` (normally `docs/`), warns about one the
  specification does not hold, and **Open** jumps to it
- the **layout switch** in the toolbar puts the detail editor next to the table or below it; the choice applies to
  every open questions editor and is remembered
- invalid input is marked in the field and in the table; an error that was already in the file only shows as a
  warning until you change that input

The Markdown stays available in the text editor; both edit the same document, and every question you leave
untouched is written back character for character, so a commit only shows the questions you changed. A file the
editor cannot read completely (a `## ` heading without an `OQ-` id, a duplicate id, an unknown status) is not
edited: the editor lists the sections and offers the text editor.

**AI Unified Process: Open Questions** opens the file, and offers to create `docs/open_questions.md` from the
skill's template when there is none.

### CodeLens navigation

In Java:

* A **Spec: UC-XXX** lens above `@UseCase(id = "UC-XXX")` jumps to the matching spec file, landing on the scenario
  heading and any business rule headings referenced via `businessRules = {...}`.

In code comments (the markers the implementation carries instead of `@UseCase`):

* A **Spec: UC-XXX BR-YYY** lens above `// UC-XXX BR-YYY: …`, `-- UC-XXX BR-YYY: …` or a Javadoc line
  `UC-XXX BR-YYY: …` jumps to that business rule in the spec, `UC-XXX A1` or `UC-XXX 3a` to that alternative flow, and
  a plain `UC-XXX` to the spec file. A rule or flow the spec does not declare falls back to the spec file.
  `UC-007 / UC-008 BR-001` names BR-001 of both Use Cases; a line with several references offers a quick pick.
* Comments are recognized in Java, Kotlin, Groovy, Scala, TypeScript, JavaScript, Go, C#, Rust, Swift, PHP, C/C++, SQL,
  XML, HTML, CSS/SCSS/Less, Vue, Svelte, Razor, Python, shell, YAML and `.properties` files. Dependencies and build
  output (`node_modules`, `target`, `build`, `dist`, …) are skipped.

In Markdown specs:

* `**Use Case ID:** UC-XXX` jumps to all test methods annotated with that ID.
* `# Title` (H1) jumps to the test class(es) containing those methods.
* `## Main Success Scenario` / `## Hauptszenario` / `## Hauptablauf` jumps to test methods with no `scenario`
  attribute (or one of those labels as the `scenario` value).
* `### A1: ...` or `### 3a. ...` (alternative-flow headings coded as `<Letter><Digits>` or `<Step><letter>`) jumps to
  test methods whose `scenario` starts with that code.
* `### BR-XXX` business rule headings — or `- **BR-XXX:** …` bullet items — jump to test methods
  that reference that rule via `businessRules = {"BR-XXX"}`, scoped to the Use Case declared by the spec file
  (rule ids are unique only within a UC).

A second **N implementation markers** lens on the same lines jumps to the code comments that carry a matching marker
(test sources excluded, they link through `@UseCase`; they are told by path, such as `src/test/`, `tests/`,
`*Test.java`, `*IT.java` or `*.spec.ts`):

* `### BR-XXX` / `- **BR-XXX:** …` jumps to the `UC-XXX BR-XXX` markers of that Use Case, `### A1: ...` / `### 3a. ...`
  to the `UC-XXX A1` / `UC-XXX 3a` markers.
* `**Use Case ID:** UC-XXX` — or the H1 title `# UC-XXX: …` when the spec has no such line — jumps to every marker
  of the Use Case.

Between architecture tests and ADRs:

* A **Decision: ADR-XXX** lens above `@ArchitectureDecision("ADR-XXX")` (Java) or `[ArchitectureDecision("ADR-XXX")]`
  (C#) jumps to that ADR. The marker may sit on a field, as ArchUnit rules usually are, on a method or on a class, and
  may name several ADRs (`{"ADR-003", "ADR-007"}`), which offers a quick pick.
* An **N architecture tests** lens on the H1 title of an ADR jumps to the rules that carry its ID.

### Go to Definition and Find References

Both work in both directions, mirroring the CodeLenses:

* On a `@UseCase` annotation or its `id` literal — the spec leaves (scenario heading + BR headings).
* On a string inside `businessRules = {...}` — the matching `### BR-XXX` heading in the spec.
* On `**Use Case ID:** UC-XXX`, the H1 title, `## Main Success Scenario`, `### A1: ...`, and `### BR-XXX` lines —
  the corresponding test methods or test classes. Find References adds the Use Case markers in code comments.
* On a marker in a code comment (`// UC-XXX BR-YYY: …`) — Go to Definition opens the spec line, Find References also
  lists the tests and the other markers.
* On `@ArchitectureDecision("ADR-XXX")` — Go to Definition opens the ADR, Find References also lists the other
  architecture tests of that ADR. On the H1 title of an ADR — its architecture tests.

### Diagnostics

* **Use Case ID has no matching spec** — flags `@UseCase(id = "UC-XXX")` whose ID has no spec file in the workspace.

## Conventions used

The extension works with the Markdown conventions from the AI Unified Process PetClinic example:

```markdown
# View Veterinarians

**Use Case ID:** UC-002

## Main Success Scenario

### A1: No Veterinarians Found

### BR-001: Lazy Loading
```

and with the German AI Unified Process spec style, which declares the ID in the title and codes alternative flows by step:

```markdown
# UC-001: Kunde suchen

## Hauptablauf

## Alternativabläufe

### 3a. Keine Treffer gefunden

## Geschäftsregeln

- **BR-001:** Inaktive Kunden werden standardmässig nicht angezeigt.
```

Use Case IDs may be plain `UC-XXX` or the `SUC-XXX` / `BUC-XXX` variants (System / Business Use Case). Spec files are
matched three ways:

* **By file name** — the ID at the start of the name (`UC-002-view-veterinarians.md`,
  `UC-032_Kundeninformationen_bearbeiten.md`, `SUC-001-*.md`, `BUC-001-*.md`) or after an arbitrary project prefix
  (`petclinic-UC-002-*.md`, `*-SUC-*.md`, `*-BUC-*.md`).
* **By body line** — a `**Use Case ID:** UC-XXX` declaration anywhere in the file.
* **By title** — an H1 starting with the ID, e.g. `# UC-001: Kunde suchen` (used when no body line exists).

An ADR is a Markdown file with its ID at the start of the file name (`ADR-003-views-call-services.md`) or, when the name
has none, of the H1 title (`# ADR-003: Views call services`).

## Build

```bash
npm install
npm run build        # type-check + bundle to dist/extension.js
npm test             # unit tests (vitest)
```

## Try it locally

Open this folder in VS Code and press `F5` (Run Extension). A new Extension Development Host window opens with the
extension loaded — open your `aiup-petclinic` project in it.

## Install

```bash
npm run package      # produces aiup-navigator-<version>.vsix
```

Then in VS Code: `Extensions` panel → `…` menu → `Install from VSIX...`.

## Notes

* The spec lookup scans Markdown files in the workspace and keeps them in an in-memory index refreshed by file
  watchers. For typical AI Unified Process repos this is fast because the spec folder is small.
* Java and C# files are scanned with a lightweight regex-based reader (no language server required); C# files below
  `bin/` and `obj/` are skipped. If you rename the
  annotation, the lookup still works as long as it is called `UseCase`.
