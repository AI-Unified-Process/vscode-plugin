import { describe, expect, it } from 'vitest';
import { scanDecisionAnnotations } from './decisionScan';

const java = `package com.example.shop.architecture;

/** Rules marked {@code @ArchitectureDecision("ADR-999")} name their decision. */
@AnalyzeClasses(packages = "com.example.shop")
@ArchitectureDecision("ADR-001")
class ArchitectureTest {

    @ArchTest
    @ArchitectureDecision("ADR-003")
    static final ArchRule views_do_not_call_repositories =
        noClasses().that().resideInAPackage("..ui..")
            .because("ADR-003: views call the service layer only");

    @ArchitectureDecision({"ADR-003", "ADR-007"})
    @ArchTest // both decisions
    static final ArchRule two_decisions = noClasses().should().bePublic();

    // @ArchitectureDecision("ADR-998")
    @com.example.ArchitectureDecision(value = "ADR-004")
    @DisplayName("modules (all)")
    @Test
    void verifies_modules() {
    }
}
`;

const summary = (path: string, text: string) =>
  scanDecisionAnnotations(path, text).map((a) => [
    a.targetName,
    ...a.decisions.map((d) => d.value),
  ]);

describe('scanDecisionAnnotations', () => {
  it('finds the marker on classes, fields and methods', () => {
    expect(summary('/ArchitectureTest.java', java)).toEqual([
      ['ArchitectureTest', 'ADR-001'],
      ['views_do_not_call_repositories', 'ADR-003'],
      ['two_decisions', 'ADR-003', 'ADR-007'],
      ['verifies_modules', 'ADR-004'],
    ]);
  });

  it('reports the offsets of the ids and of the annotated element', () => {
    for (const annotation of scanDecisionAnnotations('/ArchitectureTest.java', java)) {
      expect(java.startsWith(annotation.targetName!, annotation.targetStart)).toBe(true);
      expect(java[annotation.start]).toBe('@');
      expect(java[annotation.end - 1]).toBe(')');
      for (const decision of annotation.decisions) {
        expect(java.slice(decision.start, decision.end)).toBe(decision.value);
      }
    }
  });

  it('ignores the declaration of the annotation', () => {
    expect(
      summary('/A.java', 'public @interface ArchitectureDecision {\n    String[] value();\n}'),
    ).toEqual([]);
  });

  it('finds the C# attribute on test methods and classes', () => {
    const csharp = `namespace Shop.Tests.Architecture;

[ArchitectureDecision("ADR-001")]
public class ArchitectureTests
{
    [Fact]
    [ArchitectureDecision("ADR-003")]
    public void Handlers_do_not_use_the_DbContext()
    {
    }

    [Fact, ArchitectureDecision("ADR-003", "ADR-007")]
    [Trait("Category", "Architecture")]
    public async Task Two_decisions() => await Check();

    [Traceability.ArchitectureDecisionAttribute(ids: ["ADR-004"])]
    [Theory]
    public void Generic<T>(T value) { }
}
`;
    expect(summary('/ArchitectureTests.cs', csharp)).toEqual([
      ['ArchitectureTests', 'ADR-001'],
      ['Handlers_do_not_use_the_DbContext', 'ADR-003'],
      ['Two_decisions', 'ADR-003', 'ADR-007'],
      ['Generic', 'ADR-004'],
    ]);
  });

  it('ignores the declaration of the C# attribute', () => {
    const declaration = `[AttributeUsage(AttributeTargets.Class | AttributeTargets.Method, AllowMultiple = false)]
public sealed class ArchitectureDecisionAttribute(params string[] ids) : Attribute { }`;
    expect(summary('/ArchitectureDecisionAttribute.cs', declaration)).toEqual([]);
  });
});
