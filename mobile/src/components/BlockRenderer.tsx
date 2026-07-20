import React from 'react'
import { View, Text, StyleSheet, Linking } from 'react-native'

type TipTapMark = {
  type: string
  attrs?: Record<string, any>
}

type TipTapNode = {
  type: string
  text?: string
  content?: TipTapNode[]
  attrs?: Record<string, any>
  marks?: TipTapMark[]
}

type Props = {
  content: string
  blockType: string
}

export default function BlockRenderer({ content, blockType }: Props) {
  // Try to parse as TipTap JSON
  let doc: TipTapNode | null = null
  try {
    const parsed = JSON.parse(content)
    if (parsed && typeof parsed === 'object' && parsed.type) {
      doc = parsed as TipTapNode
    }
  } catch {
    // Not JSON — render as plain text
  }

  if (!doc) {
    return <Text style={styles.paragraph}>{content}</Text>
  }

  return <View>{renderNode(doc)}</View>
}

function renderNode(node: TipTapNode, key?: string): React.ReactNode {
  switch (node.type) {
    case 'doc':
      return <View key={key}>{node.content?.map((child, i) => renderNode(child, `${key ?? 'doc'}-${i}`))}</View>

    case 'paragraph':
      return (
        <Text key={key} style={styles.paragraph}>
          {node.content?.map((child, i) => renderNode(child, `${key}-p-${i}`)) ?? '\n'}
        </Text>
      )

    case 'heading': {
      const level = node.attrs?.level ?? 1
      const headingStyle = level === 1 ? styles.h1 : level === 2 ? styles.h2 : styles.h3
      return (
        <Text key={key} style={headingStyle}>
          {node.content?.map((child, i) => renderNode(child, `${key}-h-${i}`))}
        </Text>
      )
    }

    case 'bulletList':
      return (
        <View key={key} style={styles.list}>
          {node.content?.map((child, i) => renderNode(child, `${key}-ul-${i}`))}
        </View>
      )

    case 'orderedList':
      return (
        <View key={key} style={styles.list}>
          {node.content?.map((child, i) => {
            // Wrap in numbered prefix
            return (
              <View key={`${key}-ol-${i}`} style={styles.listItem}>
                <Text style={styles.listBullet}>{i + 1}.</Text>
                <View style={{ flex: 1 }}>{renderNode(child, `${key}-ol-c-${i}`)}</View>
              </View>
            )
          })}
        </View>
      )

    case 'listItem':
      if (!node.content) return null
      // Check if parent is bulletList (default) or orderedList (handled above)
      return (
        <View key={key} style={styles.listItem}>
          <Text style={styles.listBullet}>•</Text>
          <View style={{ flex: 1 }}>
            {node.content.map((child, i) => renderNode(child, `${key}-li-${i}`))}
          </View>
        </View>
      )

    case 'codeBlock':
      return (
        <View key={key} style={styles.codeBlock}>
          <Text style={styles.codeText}>
            {node.content?.map((child, i) => renderNode(child, `${key}-cb-${i}`)) ?? ''}
          </Text>
        </View>
      )

    case 'blockquote':
      return (
        <View key={key} style={styles.blockquote}>
          {node.content?.map((child, i) => renderNode(child, `${key}-bq-${i}`))}
        </View>
      )

    case 'horizontalRule':
      return <View key={key} style={styles.hr} />

    case 'text':
      return applyMarks(node.text ?? '', node.marks, key)

    default:
      // Unknown node type — render text content if available
      if (node.text) return <Text key={key} style={styles.paragraph}>{node.text}</Text>
      if (node.content) return <View key={key}>{node.content.map((child, i) => renderNode(child, `${key}-unk-${i}`))}</View>
      return null
  }
}

function applyMarks(text: string, marks?: TipTapMark[], key?: string): React.ReactNode {
  if (!marks || marks.length === 0) {
    return <Text key={key}>{text}</Text>
  }

  let style: any = {}
  let isLink = false
  let href = ''

  for (const mark of marks) {
    switch (mark.type) {
      case 'bold':
        style.fontWeight = '700'
        break
      case 'italic':
        style.fontStyle = 'italic'
        break
      case 'strike':
        style.textDecorationLine = 'line-through'
        break
      case 'code':
        style.fontFamily = 'monospace'
        style.backgroundColor = '#1e2028'
        style.paddingHorizontal = 4
        style.borderRadius = 3
        style.fontSize = 13
        break
      case 'link':
        style.color = '#6f7cf7'
        style.textDecorationLine = 'underline'
        isLink = true
        href = mark.attrs?.href ?? ''
        break
    }
  }

  if (isLink && href) {
    return (
      <Text key={key} style={style} onPress={() => void Linking.openURL(href)}>
        {text}
      </Text>
    )
  }

  return <Text key={key} style={style}>{text}</Text>
}

const styles = StyleSheet.create({
  paragraph: { color: '#e8eaed', fontSize: 16, lineHeight: 24, marginBottom: 8 },
  h1: { color: '#e8eaed', fontSize: 26, fontWeight: '700', marginTop: 20, marginBottom: 8 },
  h2: { color: '#e8eaed', fontSize: 22, fontWeight: '700', marginTop: 16, marginBottom: 6 },
  h3: { color: '#e8eaed', fontSize: 18, fontWeight: '600', marginTop: 12, marginBottom: 4 },
  list: { marginBottom: 8, paddingLeft: 4 },
  listItem: { flexDirection: 'row', marginBottom: 4, gap: 8 },
  listBullet: { color: '#6f7cf7', fontSize: 16, width: 16 },
  codeBlock: { backgroundColor: '#1a1c23', borderRadius: 6, padding: 12, marginBottom: 8 },
  codeText: { color: '#c4c7cc', fontFamily: 'monospace', fontSize: 13, lineHeight: 20 },
  blockquote: { borderLeftWidth: 3, borderLeftColor: '#6f7cf7', paddingLeft: 12, marginBottom: 8, marginLeft: 4 },
  hr: { height: 1, backgroundColor: '#1e2028', marginVertical: 16 },
})
