import ts from 'typescript'
import { describe, expect, it } from 'vitest'

const sourceModules = import.meta.glob('./**/*.{ts,tsx}', {
  query: '?raw',
  import: 'default',
  eager: true,
}) as Record<string, string>

type InvokeIssue = {
  file: string
  line: number
  message: string
}

function propertyName(property: ts.ObjectLiteralElementLike): string | null {
  if (ts.isShorthandPropertyAssignment(property)) return property.name.text
  if (!ts.isPropertyAssignment(property)) return null
  if (ts.isIdentifier(property.name) || ts.isStringLiteral(property.name)) {
    return property.name.text
  }
  return null
}

function inspectInvokeArguments(file: string, source: string): InvokeIssue[] {
  const sourceFile = ts.createSourceFile(
    file,
    source,
    ts.ScriptTarget.Latest,
    true,
    file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  )
  const issues: InvokeIssue[] = []

  function visit(node: ts.Node): void {
    if (
      ts.isCallExpression(node)
      && ts.isIdentifier(node.expression)
      && node.expression.text === 'invoke'
      && node.arguments[1]
      && ts.isObjectLiteralExpression(node.arguments[1])
    ) {
      const names = new Set<string>()
      for (const property of node.arguments[1].properties) {
        const name = propertyName(property)
        if (!name) continue
        const line = sourceFile.getLineAndCharacterOfPosition(property.getStart(sourceFile)).line + 1
        if (name.includes('_')) {
          issues.push({ file, line, message: `Tauri argument '${name}' must be camelCase` })
        }
        if (names.has(name)) {
          issues.push({ file, line, message: `Duplicate Tauri argument '${name}'` })
        }
        names.add(name)
      }
    }
    ts.forEachChild(node, visit)
  }

  visit(sourceFile)
  return issues
}

describe('Tauri invoke argument contracts', () => {
  it('uses unique camelCase keys for top-level command arguments', () => {
    const issues = Object.entries(sourceModules).flatMap(([file, source]) =>
      inspectInvokeArguments(file, source),
    )
    const formatted = issues.map(
      (issue) => `${issue.file}:${issue.line} ${issue.message}`,
    )

    expect(formatted).toEqual([])
  })
})
