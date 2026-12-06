export type ERKeyKind = 'none' | 'primary' | 'foreign'
export type ERCardinality = 'one' | 'zero-one' | 'many'

export type ERAttribute = {
  id: string
  name: string
  dataType: string
  key: ERKeyKind
  nullable: boolean
}

export type EREntity = {
  name: string
  attributes: ERAttribute[]
}

export type ERRelationship = {
  sourceCardinality: ERCardinality
  targetCardinality: ERCardinality
  identifying: boolean
}

export const DEFAULT_ER_ENTITY: EREntity = {
  name: 'Entity',
  attributes: [
    { id: 'id', name: 'id', dataType: 'uuid', key: 'primary', nullable: false },
  ],
}

export const DEFAULT_ER_RELATIONSHIP: ERRelationship = {
  sourceCardinality: 'one',
  targetCardinality: 'many',
  identifying: false,
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value)

const isKeyKind = (value: unknown): value is ERKeyKind =>
  value === 'none' || value === 'primary' || value === 'foreign'

const isCardinality = (value: unknown): value is ERCardinality =>
  value === 'one' || value === 'zero-one' || value === 'many'

export function parseEREntity(properties: Record<string, unknown> | null | undefined): EREntity {
  const entity = isRecord(properties?.entity) ? properties.entity : properties
  const rawAttributes = Array.isArray(entity?.attributes) ? entity.attributes : []
  const attributes = rawAttributes.flatMap<ERAttribute>((entry, index) => {
    if (!isRecord(entry)) return []
    return [{
      id: typeof entry.id === 'string' && entry.id ? entry.id : `attribute-${index}`,
      name: typeof entry.name === 'string' ? entry.name : '',
      dataType: typeof entry.dataType === 'string' ? entry.dataType : 'text',
      key: isKeyKind(entry.key) ? entry.key : 'none',
      nullable: entry.nullable === true,
    }]
  })
  return {
    name: typeof entity?.name === 'string' && entity.name.trim() ? entity.name : DEFAULT_ER_ENTITY.name,
    attributes: attributes.length ? attributes : DEFAULT_ER_ENTITY.attributes.map((attribute) => ({ ...attribute })),
  }
}

export function parseERRelationship(properties: string | null | undefined): {
  raw: Record<string, unknown>
  relationship: ERRelationship
} {
  let raw: Record<string, unknown> = {}
  if (properties) {
    try {
      const parsed: unknown = JSON.parse(properties)
      if (isRecord(parsed)) raw = parsed
    } catch {
      raw = {}
    }
  }
  const relationship = isRecord(raw.relationship) ? raw.relationship : raw
  return {
    raw,
    relationship: {
      sourceCardinality: isCardinality(relationship.sourceCardinality)
        ? relationship.sourceCardinality
        : DEFAULT_ER_RELATIONSHIP.sourceCardinality,
      targetCardinality: isCardinality(relationship.targetCardinality)
        ? relationship.targetCardinality
        : DEFAULT_ER_RELATIONSHIP.targetCardinality,
      identifying: relationship.identifying === true,
    },
  }
}

export function cardinalityLabel(cardinality: ERCardinality): string {
  if (cardinality === 'zero-one') return '0..1'
  if (cardinality === 'many') return '0..*'
  return '1'
}
