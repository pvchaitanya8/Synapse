export type SectionNodeProperties = {
  title?: string
  childIds?: string[]
}

const isStringArray = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((entry) => typeof entry === 'string')

export const parseSectionNodeProperties = (properties: Record<string, unknown> | null | undefined): SectionNodeProperties => {
  if (!properties) {
    return { childIds: [] }
  }

  return {
    title: typeof properties.title === 'string' ? properties.title : undefined,
    childIds: isStringArray(properties.childIds) ? properties.childIds : [],
  }
}
