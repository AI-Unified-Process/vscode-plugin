/**
 * A lightweight scanner for the `@UseCase` annotations of Java tests and the
 * `[UseCase(...)]` attributes of C# tests. VS Code has no Java or C# PSI, so
 * the scanner is regex-based over raw text: good enough for the AI Unified
 * Process convention (string-literal attributes on test methods) without
 * pulling in a language server dependency.
 */

export interface BusinessRuleRef {
  value: string;
  /** Offset of the literal's first content character (after the opening quote). */
  start: number;
  end: number;
}

export interface JavaUseCaseAnnotation {
  id?: string;
  /** Offsets of the id literal content (without quotes); annotation start if absent. */
  idStart: number;
  idEnd: number;
  scenario?: string;
  businessRules: BusinessRuleRef[];
  /** Offset of the `@` sign (Java) or of the attribute name (C#). */
  annotationStart: number;
  /** Offset just past the closing `)`. */
  annotationEnd: number;
  methodName?: string;
  methodNameStart: number;
}

export interface JavaScanResult {
  annotations: JavaUseCaseAnnotation[];
  /** True if this file declares `@interface UseCase` (Java) or `class UseCaseAttribute` (C#). */
  hasAnnotationType: boolean;
  className?: string;
  classNameStart: number;
}

const ANNOTATION_USE = /@UseCase\s*\(/g;
const ANNOTATION_TYPE = /@\s*interface\s+UseCase\b/;
const TYPE_DECLARATION = /\b(?:class|interface|enum|record)\s+([A-Za-z_$][\w$]*)/;
const METHOD_CANDIDATE = /([A-Za-z_$][\w$]*)\s*\(/g;

/**
 * A C# `UseCase` attribute inside an attribute section: `[UseCase(`,
 * `[Fact, UseCase(`, `[method: UseCaseAttribute(`, `[Traceability.UseCase(`.
 * Group 1 is the attribute name.
 */
const CSHARP_ATTRIBUTE_USE =
  /[[,]\s*(?:[A-Za-z_]\w*\s*:(?!:)\s*)?(?:[A-Za-z_][\w.]*\.)?(UseCase(?:Attribute)?)\s*\(/g;
const CSHARP_ATTRIBUTE_TYPE = /\bclass\s+UseCaseAttribute\b/;
const CSHARP_TYPE_DECLARATION = /\b(?:class|interface|enum|record|struct)\s+([A-Za-z_][\w]*)/;
const STRING_LITERAL = /"((?:[^"\\]|\\.)*)"/;

/** Identifiers before `(` that can never be a method declaration name. */
const NON_METHOD_KEYWORDS = new Set([
  'if',
  'for',
  'while',
  'switch',
  'catch',
  'new',
  'return',
  'synchronized',
  'this',
  'super',
  'assert',
  'do',
  'try',
  'throw',
]);

/** How far past the annotation we look for the annotated method's name. */
const METHOD_SEARCH_WINDOW = 2000;

export function scanJavaSource(text: string): JavaScanResult {
  const annotations: JavaUseCaseAnnotation[] = [];
  ANNOTATION_USE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = ANNOTATION_USE.exec(text)) !== null) {
    const argsStart = match.index + match[0].length;
    const argsEnd = findClosing(text, argsStart, '(', ')');
    if (argsEnd < 0) {
      break;
    }
    annotations.push(parseAnnotation(text, match.index, argsStart, argsEnd));
    ANNOTATION_USE.lastIndex = argsEnd + 1;
  }

  const typeMatch = TYPE_DECLARATION.exec(text);
  return {
    annotations,
    hasAnnotationType: ANNOTATION_TYPE.test(text),
    className: typeMatch?.[1],
    classNameStart: typeMatch ? typeMatch.index + typeMatch[0].indexOf(typeMatch[1]) : 0,
  };
}

/** True if the file is a C# source, scanned with {@link scanCSharpSource}. */
export function isCSharpPath(path: string): boolean {
  return path.toLowerCase().endsWith('.cs');
}

/** True if the file can carry `@UseCase` annotations or `[UseCase]` attributes. */
export function isTestScanPath(path: string): boolean {
  return path.endsWith('.java') || isCSharpPath(path);
}

/** Scans a Java or C# file, chosen by its path. */
export function scanTestSource(path: string, text: string): JavaScanResult {
  return isCSharpPath(path) ? scanCSharpSource(text) : scanJavaSource(text);
}

/**
 * Scans a C# file for `[UseCase("UC-002", Scenario = "A6: …",
 * BusinessRules = ["BR-005"])]` attributes. The id is the first positional
 * argument (or `id: "…"`); `BusinessRules` takes a collection expression
 * `[…]`, an array `new[] { … }` or a single string.
 */
export function scanCSharpSource(text: string): JavaScanResult {
  const annotations: JavaUseCaseAnnotation[] = [];
  CSHARP_ATTRIBUTE_USE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = CSHARP_ATTRIBUTE_USE.exec(text)) !== null) {
    const nameStart = match.index + match[0].lastIndexOf(match[1]);
    const argsStart = match.index + match[0].length;
    const argsEnd = findClosing(text, argsStart, '(', ')');
    if (argsEnd < 0) {
      break;
    }
    annotations.push(parseCSharpAttribute(text, nameStart, match[1], argsStart, argsEnd));
    CSHARP_ATTRIBUTE_USE.lastIndex = argsEnd + 1;
  }

  const typeMatch = CSHARP_TYPE_DECLARATION.exec(text);
  return {
    annotations,
    hasAnnotationType: CSHARP_ATTRIBUTE_TYPE.test(text),
    className: typeMatch?.[1],
    classNameStart: typeMatch ? typeMatch.index + typeMatch[0].indexOf(typeMatch[1]) : 0,
  };
}

function parseCSharpAttribute(
  text: string,
  nameStart: number,
  name: string,
  argsStart: number,
  argsEnd: number,
): JavaUseCaseAnnotation {
  const args = text.slice(argsStart, argsEnd);

  // The id: the first argument when it is a string literal, or `id: "…"`.
  const idMatch =
    /^\s*(?:id\s*:\s*)?"((?:[^"\\]|\\.)*)"/.exec(args) ??
    /\bid\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(args);
  const idContentStart = idMatch ? argsStart + idMatch.index + idMatch[0].indexOf('"') + 1 : -1;

  const scenarioMatch = /\bScenario\s*=\s*"((?:[^"\\]|\\.)*)"/.exec(args);

  const businessRules: BusinessRuleRef[] = [];
  const brMatch =
    /\bBusinessRules\s*=\s*(\[[\s\S]*?\]|new\s*(?:string\s*)?\[\s*\]\s*\{[\s\S]*?\}|"(?:[^"\\]|\\.)*")/.exec(
      args,
    );
  if (brMatch) {
    const groupStart = argsStart + brMatch.index + brMatch[0].indexOf(brMatch[1]);
    for (const literal of brMatch[1].matchAll(new RegExp(STRING_LITERAL, 'g'))) {
      const start = groupStart + literal.index + 1;
      businessRules.push({
        value: unescapeJava(literal[1]),
        start,
        end: start + literal[1].length,
      });
    }
  }

  const method = findAnnotatedMethod(text, skipCSharpAttributeSections(text, argsEnd + 1));
  return {
    id: idMatch ? unescapeJava(idMatch[1]) : undefined,
    idStart: idMatch ? idContentStart : nameStart,
    idEnd: idMatch ? idContentStart + idMatch[1].length : nameStart + name.length,
    scenario: scenarioMatch ? unescapeJava(scenarioMatch[1]) : undefined,
    businessRules,
    annotationStart: nameStart,
    annotationEnd: argsEnd + 1,
    methodName: method?.name,
    methodNameStart: method?.start ?? nameStart,
  };
}

/**
 * The offset after the attribute section the `UseCase` attribute sits in and
 * every attribute section that follows it (`[Fact]`, `[InlineData(1, 2)]`), so
 * that the method search does not take an attribute name for the method.
 */
function skipCSharpAttributeSections(text: string, from: number): number {
  const sectionEnd = findClosing(text, from, '[', ']');
  if (sectionEnd < 0) {
    return from;
  }
  let i = sectionEnd + 1;
  for (;;) {
    while (i < text.length && /\s/.test(text[i])) {
      i++;
    }
    if (text.startsWith('//', i)) {
      const end = text.indexOf('\n', i);
      i = end < 0 ? text.length : end;
    } else if (text.startsWith('/*', i)) {
      const end = text.indexOf('*/', i + 2);
      i = end < 0 ? text.length : end + 2;
    } else if (text[i] === '[') {
      const end = findClosing(text, i + 1, '[', ']');
      if (end < 0) {
        return i;
      }
      i = end + 1;
    } else {
      return i;
    }
  }
}

function parseAnnotation(
  text: string,
  annotationStart: number,
  argsStart: number,
  argsEnd: number,
): JavaUseCaseAnnotation {
  const args = text.slice(argsStart, argsEnd);

  const idMatch = /\bid\s*=\s*"((?:[^"\\]|\\.)*)"/.exec(args);
  const idContentStart = idMatch ? argsStart + idMatch.index + idMatch[0].indexOf('"') + 1 : -1;

  const scenarioMatch = /\bscenario\s*=\s*"((?:[^"\\]|\\.)*)"/.exec(args);

  const businessRules: BusinessRuleRef[] = [];
  const brMatch = /\bbusinessRules\s*=\s*(\{[\s\S]*?\}|"(?:[^"\\]|\\.)*")/.exec(args);
  if (brMatch) {
    const groupStart = argsStart + brMatch.index + brMatch[0].indexOf(brMatch[1]);
    for (const literal of brMatch[1].matchAll(/"((?:[^"\\]|\\.)*)"/g)) {
      const start = groupStart + literal.index + 1;
      businessRules.push({
        value: unescapeJava(literal[1]),
        start,
        end: start + literal[1].length,
      });
    }
  }

  const method = findAnnotatedMethod(text, argsEnd + 1);
  return {
    id: idMatch ? unescapeJava(idMatch[1]) : undefined,
    idStart: idMatch ? idContentStart : annotationStart,
    idEnd: idMatch ? idContentStart + idMatch[1].length : annotationStart + '@UseCase'.length,
    scenario: scenarioMatch ? unescapeJava(scenarioMatch[1]) : undefined,
    businessRules,
    annotationStart,
    annotationEnd: argsEnd + 1,
    methodName: method?.name,
    methodNameStart: method?.start ?? annotationStart,
  };
}

/**
 * The name of the method the annotation sits on: the first `identifier(` after
 * the annotation that is neither another annotation's name nor a keyword.
 */
function findAnnotatedMethod(text: string, from: number): { name: string; start: number } | undefined {
  METHOD_CANDIDATE.lastIndex = from;
  let match: RegExpExecArray | null;
  while ((match = METHOD_CANDIDATE.exec(text)) !== null) {
    if (match.index > from + METHOD_SEARCH_WINDOW) {
      return undefined;
    }
    let k = match.index - 1;
    while (k >= 0 && /\s/.test(text[k])) {
      k--;
    }
    if (k >= 0 && (text[k] === '@' || text[k] === '.')) {
      // another annotation (`@Test(...)`) or a qualified call — skip its
      // argument list so we don't match identifiers inside it.
      const close = findClosing(text, match.index + match[0].length, '(', ')');
      if (close > 0) {
        METHOD_CANDIDATE.lastIndex = close + 1;
      }
      continue;
    }
    if (NON_METHOD_KEYWORDS.has(match[1])) {
      continue;
    }
    return { name: match[1], start: match.index };
  }
  return undefined;
}

/**
 * The offset of the [close] bracket closing the group opened just before
 * [from]. String and char literals and comments are skipped. Returns -1 if
 * unbalanced.
 */
export function findClosing(text: string, from: number, open: string, close: string): number {
  let depth = 1;
  let i = from;
  while (i < text.length) {
    const ch = text[i];
    if (ch === '"' || ch === "'") {
      i++;
      while (i < text.length && text[i] !== ch) {
        i += text[i] === '\\' ? 2 : 1;
      }
    } else if (ch === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') {
        i++;
      }
    } else if (ch === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2);
      i = end < 0 ? text.length : end + 1;
    } else if (ch === open) {
      depth++;
    } else if (ch === close) {
      depth--;
      if (depth === 0) {
        return i;
      }
    }
    i++;
  }
  return -1;
}

export function unescapeJava(literal: string): string {
  return literal.replace(/\\(.)/g, '$1');
}
