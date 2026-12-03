import { describe, expect, it } from 'vitest';
import {
  answerParagraph,
  blockingErrors,
  columnOrder,
  defaultOrder,
  DEFAULT_FILTER,
  formatQuestion,
  isAttributionList,
  knownPeople,
  matches,
  matchName,
  nextId,
  OpenQuestion,
  OpenQuestionsDocument,
  raisedQuestion,
  SpecificationElements,
  TEMPLATE,
  validate,
  withStatus,
} from './openQuestions';

const FILE = `# Open Questions

Intro text.

## OQ-001: Can a visit be booked before the birth date?

**Element:** UC-009 BR-004
**Raised by:** /use-case-test, 2026-10-27
**Blocking:** yes
**Status:** Resolved
**Team note:** keep me

BR-004 accepts any calendar date
for a visit.

Second paragraph.

**Answer:** (a) Any date is accepted;
the visit date is not compared.
**Answered by:** S. Martinelli, 2026-11-14
**Resolved in:** UC-009 BR-004

Trailing remark.

## OQ-002: Maximum length of the comment?

**Element:** UC-003 BR-002
**Raised by:** P. Meier, 2026-10-26
**Blocking:** No
**Status:** Open
**Assigned to:** P. Meier
`;

function parse(text: string): OpenQuestionsDocument {
  const result = OpenQuestionsDocument.parse(text);
  if (!result.ok) throw new Error(JSON.stringify(result.problems));
  return result.document;
}

describe('OpenQuestionsDocument', () => {
  it('reads the fields, description, extra field lines and trailing text', () => {
    const [first, second] = parse(FILE).questions();
    expect(first).toMatchObject({
      id: 'OQ-001',
      question: 'Can a visit be booked before the birth date?',
      element: 'UC-009 BR-004',
      blocking: true,
      status: 'Resolved',
      description: 'BR-004 accepts any calendar date\nfor a visit.\n\nSecond paragraph.',
      answer: '(a) Any date is accepted;\nthe visit date is not compared.',
      answeredBy: 'S. Martinelli, 2026-11-14',
      resolvedIn: 'UC-009 BR-004',
      extraFieldLines: ['**Team note:** keep me'],
      trailingText: 'Trailing remark.',
    });
    expect(second).toMatchObject({ id: 'OQ-002', assignedTo: 'P. Meier', blocking: false, status: 'Open' });
  });

  it('writes unchanged questions exactly as read', () => {
    const document = parse(FILE);
    expect(document.write(document.questions())).toBe(FILE);
  });

  it('writes a changed question in the format of the skill and leaves the others alone', () => {
    const document = parse(FILE);
    const questions = document.questions();
    questions[1] = { ...questions[1], blocking: true };
    const written = document.write(questions);
    expect(written.startsWith(FILE.substring(0, FILE.indexOf('## OQ-002')))).toBe(true);
    expect(written).toContain('**Blocking:** Yes  \n**Status:** Open  \n**Assigned to:** P. Meier  \n');
  });

  it('writes the first question of an empty file below the template', () => {
    const document = parse('');
    const question = { ...raisedQuestion('OQ-001', 'P. Meier, 2026-12-03', 'UC-001'), question: 'Why?' };
    expect(document.write([question])).toBe(`${TEMPLATE}\n${formatQuestion(question)}`);
  });

  it('round-trips a formatted question', () => {
    const question: OpenQuestion = {
      ...raisedQuestion('OQ-004', 'P. Meier, 2026-12-03', 'FR-014'),
      question: 'Which limit?',
      assumed: '255 characters',
      description: 'Line one.\n\nLine two.',
      status: 'Withdrawn',
      withdrawn: 'Duplicate of OQ-002.',
    };
    expect(parse(TEMPLATE + '\n' + formatQuestion(question)).questions()[0]).toEqual(question);
  });

  it('reports the sections it cannot read', () => {
    const result = OpenQuestionsDocument.parse('# X\n\n## Notes\n\n## OQ-001: A\n\n**Status:** Maybe\n**Blocking:** No\n');
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.problems.map((problem) => problem.reason)).toEqual(['headingInvalid', 'statusInvalid']);
  });
});

describe('validation', () => {
  const valid = { ...raisedQuestion('OQ-003', 'P. Meier, 2026-12-03', 'UC-003 A2'), question: 'Why?' };

  it('accepts a complete question', () => {
    expect(validate(valid)).toEqual({});
  });

  it('asks for the fields the status needs', () => {
    expect(Object.keys(validate({ ...valid, status: 'Withdrawn' }, 'Open'))).toEqual(['withdrawn']);
    expect(Object.keys(validate({ ...valid, element: 'UC-003, UC-004' }))).toEqual(['element']);
    expect(Object.keys(validate({ ...valid, status: 'Resolved' }, 'Open'))).toEqual(
      expect.arrayContaining(['status', 'answer', 'answeredBy', 'resolvedIn']),
    );
  });

  it('lets Open become Answered only by answering', () => {
    const answeredQuestion = { ...valid, status: 'Answered' as const, answer: 'Yes', answeredBy: 'S. Huber, 2026-12-03' };
    expect(validate(answeredQuestion, 'Open').status).toBeDefined();
    expect(validate(answeredQuestion, 'Open', true)).toEqual({});
  });

  it('does not block on errors read from the file in unchanged inputs', () => {
    const saved = { ...valid, element: 'UC-003, UC-011 BR-005' };
    expect(blockingErrors(saved, saved, false)).toEqual({});
    const withdrawn = { ...withStatus(saved, 'Withdrawn'), withdrawn: 'Obsolete.' };
    expect(blockingErrors(withdrawn, saved, false)).toEqual({});
    expect(Object.keys(blockingErrors({ ...saved, element: 'nonsense' }, saved, false))).toEqual(['element']);
  });

  it('accepts several contributors with remarks', () => {
    expect(isAttributionList('P. Meier, 2026-11-12 (Teil A); S. Huber, 2026-11-18 (Ergänzung)')).toBe(true);
    expect(isAttributionList('P. Meier, 2026-02-30')).toBe(false);
  });
});

describe('answers', () => {
  it('turns any text into one paragraph', () => {
    expect(answerParagraph('# Title #\n\n- **one**\n> two\nthree\\')).toBe('Title  \n**one**  \ntwo  \nthree');
  });
});

describe('table', () => {
  const questions = parse(FILE).questions();

  it('shows blocking and open questions first', () => {
    const extra = { ...raisedQuestion('OQ-003', 'x, 2026-01-01'), blocking: true };
    expect([...questions, extra].sort(defaultOrder).map((q) => q.id)).toEqual(['OQ-003', 'OQ-001', 'OQ-002']);
    expect([...questions].sort(columnOrder('id', false)).map((q) => q.id)).toEqual(['OQ-002', 'OQ-001']);
  });

  it('filters by status and use case including linked requirements', () => {
    const elements = SpecificationElements.read([
      { path: 'docs/use_cases/UC-003-x.md', text: '# Use Case: X\n\n**Use Case ID:** UC-003  \n**Requirements:** [FR-014](../requirements.md)\n' },
    ]);
    const onRequirement = { ...questions[1], element: 'FR-014' };
    expect(matches(questions[1], DEFAULT_FILTER, elements)).toBe(true);
    expect(matches(questions[0], DEFAULT_FILTER, elements)).toBe(false);
    expect(matches(onRequirement, { ...DEFAULT_FILTER, useCase: 'UC-003' }, elements)).toBe(true);
    expect(matches(questions[1], { ...DEFAULT_FILTER, assignedTo: 'p. meier' }, elements)).toBe(true);
  });

  it('matches typed names and knows the people of the file', () => {
    expect(matchName('meier', ['P. Meier', 'S. Huber'])).toBe('P. Meier');
    expect(matchName('x', ['P. Meier'])).toBe('x');
    expect(knownPeople(questions, 'A. User')).toEqual(['A. User', 'P. Meier', 'S. Martinelli']);
    expect(nextId(questions)).toBe('OQ-003');
  });
});

describe('SpecificationElements', () => {
  const elements = SpecificationElements.read([
    {
      path: 'docs/use_cases/UC-001-welcome.md',
      text: [
        '# Use Case: View Welcome Page',
        '',
        '**Use Case ID:** UC-001  ',
        '**Use Case Name:** View Welcome Page  ',
        '**Requirements:** [FR-001, C-010](../requirements.md)',
        '',
        '## Main Success Scenario',
        '',
        '1. Visitor opens the page.',
        '2. System shows it.',
        '',
        '## Alternative Flows',
        '',
        '### A1: Offline',
        '',
        '## Business Rules',
        '',
        '### BR-001: Anonymous Access',
        '- **BR-002:** No cookies.',
      ].join('\n'),
    },
    { path: 'docs/requirements.md', text: '| ID | Title |\n|---|---|\n| FR-001 | Welcome Page | x |\n' },
    { path: 'docs/glossary.md', text: '| Term | Meaning |\n|---|---|\n| **Loan** | x |\n' },
    { path: 'docs/entity_model.md', text: '# Entity Model\n\n### OWNER\n\n| Attribute | Type |\n|---|---|\n| id | Integer |\n' },
  ]);

  it('offers every element of the specification', () => {
    expect(elements.elements).toEqual([
      'UC-001',
      'UC-001 step 1',
      'UC-001 step 2',
      'UC-001 A1',
      'UC-001 BR-001',
      'UC-001 BR-002',
      'FR-001',
      'Glossary: Loan',
      'Entity: OWNER',
      'Entity: OWNER.id',
    ]);
    expect(elements.display('UC-001 BR-001')).toBe('UC-001 BR-001 – Anonymous Access');
    expect(elements.requirementsByUseCase.get('UC-001')).toEqual(['FR-001', 'C-010']);
  });

  it('locates an element, a missing part at its use case', () => {
    expect(elements.locate('UC-001 A1')).toEqual({ path: 'docs/use_cases/UC-001-welcome.md', line: 13 });
    expect(elements.locate('UC-001 A9')).toEqual({ path: 'docs/use_cases/UC-001-welcome.md', line: 0 });
    expect(elements.locate('FR-001')).toEqual({ path: 'docs/requirements.md', line: 2 });
  });
});
