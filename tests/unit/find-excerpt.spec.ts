import { expect, test } from '@playwright/test'
import { findExcerpt } from '../../src/lib/documentFind'

const text = Array.from({ length: 10 }, (_, index) => `Line ${index + 1}`).join('\n')

test('a match shows the first lines and the matching lines, eliding the rest', () => {
  expect(findExcerpt(text.replace('Line 6', 'Line 6 orchid'), 'ORCHID')).toBe('Line 1\nLine 2\n…\nLine 6 orchid\n…')
  expect(findExcerpt(text, 'Line 2')).toBe('Line 1\nLine 2\n…')
  expect(findExcerpt(text, 'Line 10')).toBe('Line 1\nLine 2\n…\nLine 10')
  expect(findExcerpt('Short\nTasks', 'tasks')).toBe('Short\nTasks')
})

test('a match across a line break shows both lines', () => {
  expect(findExcerpt(text, '4 line 5')).toBe('Line 1\nLine 2\n…\nLine 4\nLine 5\n…')
})

test('a common match shows only a few matching lines', () => {
  expect(findExcerpt(text, 'line')).toBe('Line 1\nLine 2\nLine 3\nLine 4\nLine 5\nLine 6\nLine 7\n…')
})

test('no match or an empty query gives nothing', () => {
  expect(findExcerpt(text, 'tulip')).toBeUndefined()
  expect(findExcerpt(text, '  ')).toBeUndefined()
})
