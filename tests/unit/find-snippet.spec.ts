import { expect, test } from '@playwright/test'
import { findSnippet, textOpening } from '../../src/lib/documentFind'

const text = Array.from({ length: 10 }, (_, index) => `Line ${index + 1}`).join('\n')
const long = `${'alpha '.repeat(30)}orchid ${'beta '.repeat(80)}`.trim()

test('a match shows its own line onward, eliding what comes before', () => {
  expect(findSnippet(text.replace('Line 6', 'Line 6 orchid'), 'ORCHID')).toBe('…Line 6 orchid\nLine 7\nLine 8\nLine 9\nLine 10')
  expect(findSnippet('Short\nTasks', 'short')).toBe('Short\nTasks')
})

test('a match deep in a long line shows a few words before it and cuts the rest at a word', () => {
  const snippet = findSnippet(long, 'orchid')!
  expect(snippet).toMatch(/^…alpha (alpha )+orchid beta (beta )*beta…$/)
  expect(snippet.indexOf('orchid')).toBeLessThanOrEqual(42)
  expect(snippet.length).toBeLessThanOrEqual(245)
})

test('a match across a line break starts on its first line', () => {
  expect(findSnippet(text, '4 line 5', { length: 14 })).toBe('…Line 4\nLine 5…')
})

test('a search matching only the name shows the opening', () => {
  expect(textOpening(long, 20)).toBe('alpha alpha alpha…')
  expect(textOpening('Short\nTasks')).toBe('Short\nTasks')
})

test('no match or an empty query gives nothing', () => {
  expect(findSnippet(text, 'tulip')).toBeUndefined()
  expect(findSnippet(text, '  ')).toBeUndefined()
})
