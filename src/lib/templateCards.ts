import type { DailyTemplate, Id, ListTemplate, TemplateItem } from './types'

export interface TemplateCard {
  id: Id
  name: string
  size: string
  over: boolean
  preview: string
}

function previewText(texts: string[]): string {
  return texts.map((text) => text.trim()).filter(Boolean).slice(0, 3).join(', ')
}

function rowCount(items: TemplateItem[]): number {
  return items.reduce((sum, item) => sum + 1 + rowCount(item.children), 0)
}

export function dayTemplateCard({ id, name, items }: DailyTemplate): TemplateCard {
  return {
    id,
    name,
    size: String(rowCount(items)),
    over: false,
    preview: previewText(items.map((item) => item.options.find((option) => option.text.trim())?.text ?? '')),
  }
}

export function listTemplateCard({ id, name, items, maxExpectedWords }: ListTemplate, expectedWords: number): TemplateCard {
  const words = Math.round(expectedWords)
  return {
    id,
    name,
    size: maxExpectedWords > 0 ? `${words} / ${maxExpectedWords} words` : `${words} ${words === 1 ? 'word' : 'words'}`,
    over: maxExpectedWords > 0 && words > maxExpectedWords,
    preview: previewText(items.map((item) => item.text)),
  }
}
