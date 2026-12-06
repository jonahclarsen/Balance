import { expect, test } from '@playwright/test'
import { clipboardHTML } from '../../src/lib/noteEditor/lexical/clipboard'

// The Mac app's WebView sanitizes pasted HTML and collapses plain newlines
// unless the element is marked pre-wrap.
test('copied note rows with line breaks keep them through a WebKit paste', () => {
  const html = clipboardHTML([
    { kind: 'bullet', depth: 0, html: 'Alpha', done: false, number: null },
    { kind: 'bullet', depth: 0, html: 'Beta<br>second', done: false, number: null },
    { kind: 'paragraph', depth: 0, html: 'One<br>two', done: false, number: null },
  ])
  expect(html).toBe('<ul><li>Alpha</li><li style="white-space: pre-wrap">Beta\nsecond</li></ul><p style="white-space: pre-wrap">One\ntwo</p>')
})
