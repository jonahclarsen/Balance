// Mobile-layout conformance (Pixel 7 projects): P-54 layout, P-55 toolbar
// docking, P-56 caret visibility, and basic editing on a touch viewport.

import { expect, flatten, test } from './harness'
import { item } from '../fixtures/notesCorpus'

test('P-54 the note body flows in the page without horizontal overflow and edits persist', async ({ harness }) => {
  await harness.boot({ select: 'Nested lists' })
  const note = harness.noteByTitle('Nested lists')
  const overflow = await harness.page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
  expect(overflow).toBeLessThanOrEqual(1)
  const target = flatten(note.items).find((item) => item.text === 'Sourdough')!
  await harness.block(target.id).scrollIntoViewIfNeeded()
  await harness.placeCaret(target.id, target.text.length)
  await harness.page.keyboard.type(' loaf')
  await harness.waitForNote(note.id, (stored) => flatten(stored.items).find((item) => item.id === target.id)!.text === 'Sourdough loaf')
})

test('P-55 the formatting toolbar docks above an open keyboard while editing and taps keep focus', async ({ harness }) => {
  await harness.boot({ select: 'Simple paragraphs' })
  const note = harness.noteByTitle('Simple paragraphs')
  await harness.placeCaret(note.items[0].id, 3)
  // Simulate the on-screen keyboard: shrink the visual viewport reported to the page.
  await harness.page.evaluate(() => {
    const viewport = window.visualViewport!
    Object.defineProperty(viewport, 'height', { configurable: true, get: () => window.innerHeight - 320 })
    Object.defineProperty(viewport, 'offsetTop', { configurable: true, get: () => 0 })
    viewport.dispatchEvent(new Event('resize'))
    window.dispatchEvent(new Event('resize'))
  })
  const toolbar = harness.page.getByRole('toolbar', { name: 'Note formatting' })
  await expect.poll(() => toolbar.evaluate((element) => getComputedStyle(element).position)).toBe('fixed')
  const box = (await toolbar.boundingBox())!
  const viewportHeight = harness.page.viewportSize()!.height
  expect(box.y + box.height).toBeLessThanOrEqual(viewportHeight - 320 + 2)
  await toolbar.getByRole('button', { name: 'Bold' }).dispatchEvent('pointerdown')
  expect(await harness.page.evaluate(() => document.activeElement?.closest('[data-rich-text-input]') !== null)).toBe(true)
})

test('P-56 voice typing keeps the caret above the keyboard as the phrase grows', async ({ harness }) => {
  await harness.boot({ select: 'Simple paragraphs' })
  const note = harness.noteByTitle('Simple paragraphs')
  const last = note.items[note.items.length - 1]
  await harness.placeCaret(last.id, last.text.length)
  await harness.page.evaluate(() => {
    const viewport = window.visualViewport!
    Object.defineProperty(viewport, 'height', { configurable: true, get: () => window.innerHeight - 320 })
    Object.defineProperty(viewport, 'offsetTop', { configurable: true, get: () => 0 })
    viewport.dispatchEvent(new Event('resize'))
    window.dispatchEvent(new Event('resize'))
  })
  const toolbar = harness.page.getByRole('toolbar', { name: 'Note formatting' })
  await expect.poll(() => toolbar.evaluate((element) => getComputedStyle(element).position)).toBe('fixed')

  // Gboard voice typing streams one growing composition without key presses.
  const session = await harness.page.context().newCDPSession(harness.page)
  let phrase = ''
  for (let word = 0; word < 120; word++) {
    phrase += ' spoken'
    await session.send('Input.imeSetComposition', { text: phrase, selectionStart: phrase.length, selectionEnd: phrase.length })
  }
  await expect.poll(() => harness.page.evaluate(() => {
    const selection = getSelection()!
    const range = document.createRange()
    range.setStart(selection.focusNode!, selection.focusOffset)
    range.collapse(true)
    const caret = range.getBoundingClientRect()
    const bar = document.querySelector('.note-format-toolbar')!.getBoundingClientRect()
    return caret.height > 0 && caret.top >= 0 && caret.bottom <= bar.top
  })).toBe(true)
  await session.send('Input.insertText', { text: phrase })
  await harness.waitForNote(note.id, (stored) => stored.items.at(-1)!.text.endsWith(' spoken spoken'))
})

test('checklists toggle by tap and the slash menu fits the small viewport', async ({ harness }) => {
  await harness.boot({ select: 'Checklist' })
  const note = harness.noteByTitle('Checklist')
  await harness.page.locator(`[data-note-item-id="${note.items[1].id}"]`).first().getByRole('checkbox').first().tap()
  await harness.waitForNote(note.id, (stored) => stored.items[1].done)
  const last = note.items[note.items.length - 1]
  await harness.placeCaret(last.id, last.text.length)
  await harness.page.keyboard.press('Enter')
  await harness.page.keyboard.type('/')
  const menu = harness.page.getByRole('listbox', { name: 'Note styles' })
  await expect(menu).toBeVisible()
  const box = (await menu.boundingBox())!
  const size = harness.page.viewportSize()!
  expect(box.x).toBeGreaterThanOrEqual(0)
  expect(box.x + box.width).toBeLessThanOrEqual(size.width)
  expect(box.y + box.height).toBeLessThanOrEqual(size.height)
})

test('dragging a touch selection past the docked toolbar scrolls the note', async ({ harness }) => {
  await harness.boot({ select: 'Long note' })
  const note = harness.noteByTitle('Long note')
  const first = note.items[1]
  await harness.block(first.id).scrollIntoViewIfNeeded()
  await harness.placeCaret(first.id, 0)
  await harness.page.evaluate(() => {
    const viewport = window.visualViewport!
    Object.defineProperty(viewport, 'height', { configurable: true, get: () => window.innerHeight - 320 })
    Object.defineProperty(viewport, 'offsetTop', { configurable: true, get: () => 0 })
    viewport.dispatchEvent(new Event('resize'))
    window.dispatchEvent(new Event('resize'))
  })
  const toolbar = harness.page.getByRole('toolbar', { name: 'Note formatting' })
  await expect.poll(() => toolbar.evaluate((element) => getComputedStyle(element).position)).toBe('fixed')
  // A long press starts the selection; the handle drag then extends it
  // without further page touch events.
  await harness.editorRoot().dispatchEvent('pointerdown', { pointerType: 'touch' })
  await harness.selectAcross(first.id, 0, first.id, 4)
  const scrollTop = () => harness.page.evaluate(() => window.scrollY)
  const extendTo = (offsetFromToolbar: number) => harness.page.evaluate((offset) => {
    const bar = document.querySelector<HTMLElement>('.note-format-toolbar')!
    bar.style.pointerEvents = 'none'
    const point = document.caretPositionFromPoint(200, bar.getBoundingClientRect().top + offset)!
    getSelection()!.extend(point.offsetNode, point.offset)
  }, offsetFromToolbar)
  const start = await scrollTop()
  // Text still in view, even near the edge, does not scroll.
  await extendTo(-36)
  await harness.page.waitForTimeout(300)
  expect(await scrollTop()).toBe(start)
  // Just past the edge it creeps rather than jumping.
  await extendTo(12)
  await expect.poll(scrollTop).toBeGreaterThan(start)
  await harness.page.waitForTimeout(600)
  expect(await scrollTop()).toBeLessThan(start + 90)

  const hiddenBelow = flatten(note.items).find((item) => item.kind === 'heading' && item.text === 'Section 2')!
  await harness.selectAcross(first.id, 0, hiddenBelow.id, 3)
  await expect.poll(() => harness.page.evaluate(() => {
    const selection = getSelection()!
    const range = document.createRange()
    range.setStart(selection.focusNode!, selection.focusOffset)
    const end = range.getClientRects()[0]
    const bar = document.querySelector('.note-format-toolbar')!.getBoundingClientRect()
    return end && end.bottom <= bar.top
  }), { timeout: 15_000 }).toBe(true)
})

test('spaces indent an empty list row one level each and Backspace outdents it', async ({ harness }) => {
  const note = harness.noteByTitle('Simple paragraphs')
  note.items = [
    item({ kind: 'bullet', html: 'Parent', children: [item({ kind: 'bullet', html: 'Child' })] }),
    item({ kind: 'bullet', html: '' }),
  ]
  const [parent, empty] = [note.items[0], note.items[1]]
  const child = parent.children[0]
  await harness.boot({ notes: [note] })
  const depthOfEmpty = async () => {
    const stored = (await harness.storedNote(note.id))!
    if (stored.items.some((row) => row.id === empty.id)) return 0
    if (stored.items[0].children.some((row) => row.id === empty.id)) return 1
    if (stored.items[0].children[0]?.children.some((row) => row.id === empty.id)) return 2
    return -1
  }
  const textOfEmpty = async () => flatten((await harness.storedNote(note.id))!.items).find((row) => row.id === empty.id)?.text

  await harness.placeCaret(empty.id, 0)
  await harness.page.keyboard.type(' ')
  await expect.poll(depthOfEmpty).toBe(1)
  // Gboard commits a space as text without a key press.
  const session = await harness.page.context().newCDPSession(harness.page)
  await session.send('Input.insertText', { text: ' ' })
  await expect.poll(depthOfEmpty).toBe(2)
  expect(await textOfEmpty()).toBe('')
  expect(flatten((await harness.storedNote(note.id))!.items).find((row) => row.id === child.id)!.children.map((row) => row.id)).toEqual([empty.id])

  await harness.page.keyboard.press('Backspace')
  await expect.poll(depthOfEmpty).toBe(1)
  await harness.page.keyboard.press('Backspace')
  await expect.poll(depthOfEmpty).toBe(0)
  await harness.page.keyboard.type('Typed')
  await expect.poll(textOfEmpty).toBe('Typed')
  expect(flatten((await harness.storedNote(note.id))!.items).find((row) => row.id === empty.id)!.kind).toBe('bullet')
})

test('opening a note to read leaves the keyboard down; tapping under the text writes at its end', async ({ harness }) => {
  await harness.boot({ select: 'Simple paragraphs' })
  const note = harness.noteByTitle('Simple paragraphs')
  await harness.placeCaret(note.items[0].id, 3)
  await harness.page.waitForTimeout(250)
  await harness.selectNote('Checklist')
  await harness.selectNote('Simple paragraphs')
  await expect(harness.editorRoot()).toBeVisible()
  await expect(harness.editorRoot()).not.toBeFocused()
  await expect(harness.page.getByRole('toolbar', { name: 'Note formatting' })).toBeHidden()

  await harness.page.locator('.note-scroll-space').tap()
  await expect(harness.editorRoot()).toBeFocused()
  await harness.page.keyboard.type(' More')
  await harness.waitForNote(note.id, (stored) => stored.items.at(-1)!.text.endsWith(' More'))
})

test('the toolbar indents and outdents list rows', async ({ harness }) => {
  const note = harness.noteByTitle('Simple paragraphs')
  note.items = [item({ kind: 'bullet', html: 'One' }), item({ kind: 'bullet', html: 'Two' })]
  await harness.boot({ notes: [note] })
  await harness.placeCaret(note.items[1].id, 3)
  await harness.page.getByRole('button', { name: 'Indent', exact: true }).tap()
  await harness.waitForNote(note.id, (stored) => stored.items.length === 1 && stored.items[0].children.length === 1)
  await harness.page.getByRole('button', { name: 'Outdent', exact: true }).tap()
  await harness.waitForNote(note.id, (stored) => stored.items.length === 2)
})

for (const [place, fraction] of [['upper', 0.25], ['last', 0.9]] as const) {
  test(`tapping the ${place} line of a note scrolled to its end keeps that line in view as the keyboard opens`, async ({ harness }) => {
    await harness.boot({ select: 'Long note' })
    await harness.page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight))
    await harness.page.waitForTimeout(300)
    const point = await harness.page.evaluate((at) => {
      const lines = [...document.querySelectorAll('.note-text')].map((line) => line.getBoundingClientRect())
        .filter((rect) => rect.top > 120 && rect.bottom < innerHeight && rect.height > 0)
      const { left, top } = lines.reduce((best, rect) => Math.abs(rect.top - innerHeight * at) < Math.abs(best.top - innerHeight * at) ? rect : best)
      return { x: left + 30, y: top + 12 }
    }, fraction)
    await harness.page.touchscreen.tap(point.x, point.y)
    await expect.poll(() => harness.page.evaluate(() => document.activeElement?.matches('[data-note-text-input]'))).toBe(true)
    const caretTops = await harness.page.evaluate(async () => {
      const tops: number[] = []
      const viewport = window.visualViewport!
      let hidden = 0
      Object.defineProperty(viewport, 'height', { configurable: true, get: () => window.innerHeight - hidden })
      // The keyboard slides up over several frames, each resizing the viewport.
      for (let frame = 0; frame < 45; frame++) {
        if (hidden < 320) {
          hidden += 40
          viewport.dispatchEvent(new Event('resize'))
          document.dispatchEvent(new Event('selectionchange'))
        }
        await new Promise(requestAnimationFrame)
        const selection = getSelection()!
        const range = document.createRange()
        range.setStart(selection.focusNode!, selection.focusOffset)
        tops.push(Math.round(range.getClientRects()[0].top))
      }
      return tops
    })
    const settled = caretTops.at(-1)!
    const bar = await harness.page.evaluate(() => document.querySelector('.note-format-toolbar')!.getBoundingClientRect().top)
    const header = await harness.page.evaluate(() => document.querySelector('.mobile-app-header')!.getBoundingClientRect().bottom)
    expect(settled).toBeGreaterThanOrEqual(header)
    expect(settled).toBeLessThan(bar)
    // It only ever moves up from the finger, never past where it ends.
    expect(Math.min(...caretTops)).toBeGreaterThanOrEqual(settled - 2)
    if (place === 'upper') expect(Math.abs(settled - caretTops[0])).toBeLessThanOrEqual(2)
  })
}
