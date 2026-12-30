import { commentSyntaxFor, scanComments } from './commentScan';
import { findClosing, isCSharpPath, unescapeJava } from './javaScan';

/**
 * A lightweight scanner for the marker of architecture tests, written by the
 * aiup-core skill `architecture-test`: `@ArchitectureDecision("ADR-003")` in
 * Java and `[ArchitectureDecision("ADR-003")]` in C#. Unlike `@UseCase` it sits
 * on fields too (ArchUnit rules are usually constants) and on whole classes.
 */

export interface DecisionRef {
  value: string;
  /** Offsets of the literal content (without quotes). */
  start: number;
  end: number;
}

export interface DecisionAnnotation {
  decisions: DecisionRef[];
  /** Offset of the `@` sign (Java) or of the attribute name (C#). */
  start: number;
  /** Offset just past the closing `)`. */
  end: number;
  /** The annotated field, method or class; the annotation itself if none is found. */
  targetName?: string;
  targetStart: number;
}

const JAVA_USE = /@(?:[A-Za-z_$][\w$]*\s*\.\s*)*ArchitectureDecision\s*\(/g;
/** Group 1 is the attribute name, as in the `UseCase` pattern of `javaScan.ts`. */
const CSHARP_USE =
  /[[,]\s*(?:[A-Za-z_]\w*\s*:(?!:)\s*)?(?:[A-Za-z_][\w.]*\.)?(ArchitectureDecision(?:Attribute)?)\s*\(/g;

const JAVA_ANNOTATION = /@(?!\s*interface\b)\s*[A-Za-z_$][\w$]*(?:\s*\.\s*[A-Za-z_$][\w$]*)*/y;
const TRIVIA = /(?:\s+|\/\/[^\n]*|\/\*[\s\S]*?\*\/)+/y;
const TYPE_HEADER = /\b(?:class|interface|enum|record|struct)\s+([A-Za-z_$][\w$]*)/;
/** The last identifier of a declaration header, before any type parameters of a C# method. */
const LAST_IDENTIFIER = /([A-Za-z_$][\w$]*)\s*(?:<[^<>]*>\s*)?$/;

/** The architecture test markers of a Java or C# file, chosen by its path. */
export function scanDecisionAnnotations(path: string, text: string): DecisionAnnotation[] {
  if (!text.includes('ArchitectureDecision')) {
    return [];
  }
  const csharp = isCSharpPath(path);
  const syntax = commentSyntaxFor(path);
  const comments = syntax ? scanComments(text, syntax) : [];
  const result: DecisionAnnotation[] = [];
  for (const match of text.matchAll(csharp ? CSHARP_USE : JAVA_USE)) {
    const start = csharp ? match.index + match[0].lastIndexOf(match[1]) : match.index;
    if (comments.some((c) => start >= c.start && start < c.start + c.text.length)) {
      continue; // named in a comment, or commented out
    }
    const argsStart = match.index + match[0].length;
    const argsEnd = findClosing(text, argsStart, '(', ')');
    if (argsEnd < 0) {
      break;
    }
    const end = argsEnd + 1;
    const target = findTarget(text, csharp ? endOfAttributeSection(text, end) : end, csharp);
    result.push({
      decisions: stringLiterals(text, argsStart, argsEnd),
      start,
      end,
      targetName: target?.name,
      targetStart: target?.start ?? start,
    });
  }
  return result;
}

function stringLiterals(text: string, from: number, to: number): DecisionRef[] {
  return [...text.slice(from, to).matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((literal) => {
    const start = from + literal.index + 1;
    return { value: unescapeJava(literal[1]), start, end: start + literal[1].length };
  });
}

function endOfAttributeSection(text: string, from: number): number {
  const close = findClosing(text, from, '[', ']');
  return close < 0 ? from : close + 1;
}

/** The declaration after the marker, past the comments and other annotations in between. */
function findTarget(
  text: string,
  from: number,
  csharp: boolean,
): { name: string; start: number } | undefined {
  const start = skipAnnotations(text, from, csharp);
  const length = text.slice(start).search(/[=;{(]/);
  if (length < 0) {
    return undefined;
  }
  const header = text.slice(start, start + length);
  const type = TYPE_HEADER.exec(header);
  if (type) {
    // The name ends the match.
    return { name: type[1], start: start + type.index + type[0].length - type[1].length };
  }
  const member = LAST_IDENTIFIER.exec(header);
  return member ? { name: member[1], start: start + member.index } : undefined;
}

function skipAnnotations(text: string, from: number, csharp: boolean): number {
  let i = from;
  for (;;) {
    i = skip(TRIVIA, text, i);
    if (csharp) {
      const close = text[i] === '[' ? findClosing(text, i + 1, '[', ']') : -1;
      if (close < 0) {
        return i;
      }
      i = close + 1;
    } else {
      const name = skip(JAVA_ANNOTATION, text, i);
      if (name === i) {
        return i;
      }
      const args = skip(TRIVIA, text, name);
      const close = text[args] === '(' ? findClosing(text, args + 1, '(', ')') : -1;
      i = close < 0 ? name : close + 1;
    }
  }
}

/** The offset just past a sticky [pattern] at [from], or [from] if it does not match there. */
function skip(pattern: RegExp, text: string, from: number): number {
  pattern.lastIndex = from;
  return from + (pattern.exec(text)?.[0].length ?? 0);
}
