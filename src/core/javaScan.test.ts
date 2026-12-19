import { describe, expect, it } from 'vitest';
import { scanCSharpSource, scanJavaSource, scanTestSource } from './javaScan';

const source = `package com.example.petclinic;

import org.junit.jupiter.api.Test;

class VetListViewTest {

\t@UseCase(id = "UC-002")
\t@Test
\tvoid showsAllVeterinarians() {
\t}

\t@UseCase(id = "UC-002", scenario = "A1: No Veterinarians Found", businessRules = {"BR-001", "BR-002"})
\t@Test
\tvoid showsEmptyState() {
\t\tif (true) {
\t\t}
\t}

\t@UseCase(id = "UC-003", businessRules = "BR-007")
\t@DisplayName("with (parens) inside")
\t@Test
\tvoid singleRule() {
\t}
}
`;

describe('scanJavaSource', () => {
  it('finds all @UseCase annotations with their attributes', () => {
    const result = scanJavaSource(source);

    expect(result.annotations).toHaveLength(3);
    expect(result.annotations[0].id).toBe('UC-002');
    expect(result.annotations[0].scenario).toBeUndefined();
    expect(result.annotations[0].businessRules).toEqual([]);

    expect(result.annotations[1].id).toBe('UC-002');
    expect(result.annotations[1].scenario).toBe('A1: No Veterinarians Found');
    expect(result.annotations[1].businessRules.map((r) => r.value)).toEqual([
      'BR-001',
      'BR-002',
    ]);

    expect(result.annotations[2].businessRules.map((r) => r.value)).toEqual(['BR-007']);
  });

  it('resolves the annotated method name, skipping other annotations', () => {
    const result = scanJavaSource(source);

    expect(result.annotations[0].methodName).toBe('showsAllVeterinarians');
    expect(result.annotations[1].methodName).toBe('showsEmptyState');
    expect(result.annotations[2].methodName).toBe('singleRule');
  });

  it('reports the containing class', () => {
    const result = scanJavaSource(source);

    expect(result.className).toBe('VetListViewTest');
    expect(source.slice(result.classNameStart, result.classNameStart + 15)).toBe(
      'VetListViewTest',
    );
  });

  it('records the offsets of the id literal', () => {
    const result = scanJavaSource(source);
    const { idStart, idEnd } = result.annotations[0];

    expect(source.slice(idStart, idEnd)).toBe('UC-002');
  });

  it('detects the annotation type declaration', () => {
    expect(scanJavaSource('public @interface UseCase { String id(); }').hasAnnotationType).toBe(
      true,
    );
    expect(scanJavaSource(source).hasAnnotationType).toBe(false);
  });
});

const csharpSource = `namespace ShopOrders.Tests;

public class UC002CancelOrderTest
{
    [Fact]
    [UseCase("UC-002")]
    public async Task CancelsOrder() { }

    [Fact]
    [UseCase("UC-002", Scenario = "A6: Keine Berechtigung", BusinessRules = ["BR-005"], Requirements = ["C-001"])]
    public async Task RejectsWithoutPermission()
    {
        if (true) { }
    }

    [Theory, UseCase("UC-003", BusinessRules = new[] { "BR-001", "BR-002" })]
    [InlineData(1, 2)]
    // a comment (with parens)
    public void Multiple(int a, int b) { }

    [method: Traceability.UseCaseAttribute(id: "UC-004", BusinessRules = "BR-007")]
    public Task<IReadOnlyList<int>> Single() => default!;
}
`;

describe('scanCSharpSource', () => {
  it('finds all [UseCase] attributes with their arguments', () => {
    const { annotations } = scanCSharpSource(csharpSource);

    expect(annotations.map((a) => a.id)).toEqual(['UC-002', 'UC-002', 'UC-003', 'UC-004']);
    expect(annotations[0].scenario).toBeUndefined();
    expect(annotations[0].businessRules).toEqual([]);
    expect(annotations[1].scenario).toBe('A6: Keine Berechtigung');
    expect(annotations[1].businessRules.map((r) => r.value)).toEqual(['BR-005']);
    expect(annotations[2].businessRules.map((r) => r.value)).toEqual(['BR-001', 'BR-002']);
    expect(annotations[3].businessRules.map((r) => r.value)).toEqual(['BR-007']);
  });

  it('resolves the method name, skipping the other attribute sections', () => {
    const { annotations } = scanCSharpSource(csharpSource);

    expect(annotations.map((a) => a.methodName)).toEqual([
      'CancelsOrder',
      'RejectsWithoutPermission',
      'Multiple',
      'Single',
    ]);
  });

  it('records the offsets of the id literal and the business rules', () => {
    const { annotations } = scanCSharpSource(csharpSource);
    const { idStart, idEnd, businessRules } = annotations[1];

    expect(csharpSource.slice(idStart, idEnd)).toBe('UC-002');
    expect(csharpSource.slice(businessRules[0].start, businessRules[0].end)).toBe('BR-005');
  });

  it('reports the containing class and the attribute type declaration', () => {
    const result = scanCSharpSource(csharpSource);

    expect(result.className).toBe('UC002CancelOrderTest');
    expect(result.hasAnnotationType).toBe(false);
    expect(
      scanCSharpSource('public sealed class UseCaseAttribute(string id) : Attribute { }')
        .hasAnnotationType,
    ).toBe(true);
  });

  it('is chosen by the file extension', () => {
    expect(scanTestSource('/x/Test.cs', csharpSource).annotations).toHaveLength(4);
    expect(scanTestSource('/x/Test.java', csharpSource).annotations).toHaveLength(0);
  });
});
