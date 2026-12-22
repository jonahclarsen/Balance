import { expect, test } from '@playwright/test'
import {
  backspaceListTemplateItemAtStart,
  backspacePlanItemAtStart,
  backspaceTemplateOptionAtStart,
  completePlanItemDescendants,
  copyListTemplateItems,
  copyPlanItems,
  copyTemplateItems,
  indentListTemplateItems,
  indentPlanItems,
  indentTemplateItems,
  setSelectedPlanItemsDone,
} from '../../src/lib/planner'
import type { TemplateOption } from '../../src/lib/types'

type Item = {
  id: string
  text: string
  html: string
  done: boolean
  probability: number
  startMinutes: number | null
  endMinutes: number | null
  options: TemplateOption[]
  children: Item[]
  futureField: { value: string }
}

function item(id: string, children: Item[] = []): Item {
  return {
    id, text: id, html: id, done: false, probability: 100,
    startMinutes: null, endMinutes: null,
    options: [{ id: `${id}-option`, text: id, html: id, probability: 100 }],
    children, futureField: { value: id },
  }
}

function freezeTree(items: Item[]): Item[] {
  for (const node of items) {
    freezeTree(node.children)
    Object.freeze(node)
  }
  Object.freeze(items)
  return items
}

test('a selected parent and child are explicit completions even when the child comes first', () => {
  const items = freezeTree([item('parent', [item('child'), item('other')]), item('untouched')])
  const selected = ['child', 'parent']
  const checked = setSelectedPlanItemsDone(items, selected, true)
  expect(checked[0].done).toBe(true)
  expect(checked[0].children[0]).toEqual({ ...items[0].children[0], done: true })
  expect(checked[0].children[1]).toBe(items[0].children[1])
  expect(checked[1]).toBe(items[1])
  expect(setSelectedPlanItemsDone(checked, selected, true)).toBe(checked)
  const completed = completePlanItemDescendants(checked, selected)
  expect(completed.completedDescendantIds).toEqual(['other'])
  const undone = setSelectedPlanItemsDone(completed.items, selected, false)
  expect(undone[0].children.map(({ done }) => done)).toEqual([false, true])
})

for (const [kind, indent, copy] of [
  ['plan', indentPlanItems, copyPlanItems],
  ['day template', indentTemplateItems, copyTemplateItems],
  ['list template', indentListTemplateItems, copyListTemplateItems],
] as const) {
  test(`${kind}: indentation preserves selected runs, existing children, and untouched references`, () => {
    const items = freezeTree([
      item('first-selected'),
      item('parent', [item('existing')]),
      item('a', [item('a-child')]), item('b'),
      item('second-parent'), item('c'), item('d'),
      item('untouched'),
    ])
    const result = indent(items, ['first-selected', 'a', 'b', 'c', 'd'])

    expect(result.map(({ id }) => id)).toEqual(['first-selected', 'parent', 'second-parent', 'untouched'])
    expect(result[1].children.map(({ id }) => id)).toEqual(['existing', 'a', 'b'])
    expect(result[2].children.map(({ id }) => id)).toEqual(['c', 'd'])
    expect(result[0]).toBe(items[0])
    expect(result[3]).toBe(items[7])
    expect(result[1].children[0]).toBe(items[1].children[0])
    expect(result[1].children[1]).toBe(items[2])
    expect(result[1].children[2]).toBe(items[3])
    expect((result[1] as Item).futureField).toBe(items[1].futureField)
  })

  test(`${kind}: nested selected runs indent before their parent moves`, () => {
    const items = freezeTree([
      item('destination'),
      item('moving', [item('child-parent'), item('child-a'), item('child-b')]),
      item('sibling'),
    ])
    const result = indent(items, ['moving', 'child-a', 'child-b', 'sibling'])
    expect(result.map(({ id }) => id)).toEqual(['destination'])
    expect(result[0].children.map(({ id }) => id)).toEqual(['moving', 'sibling'])
    const moved = result[0].children[0]
    expect(moved.children.map(({ id }) => id)).toEqual(['child-parent'])
    expect(moved.children[0].children.map(({ id }) => id)).toEqual(['child-a', 'child-b'])
    expect(moved.children[0].children[0]).toBe(items[1].children[1])
    expect(result[0].children[1]).toBe(items[2])
  })

  test(`${kind}: ineffective indentation preserves the original tree`, () => {
    const items = freezeTree([item('first', [item('first-child')]), item('last')])
    for (const ids of [[], ['missing'], ['first'], ['first', 'last'], ['first-child']]) {
      expect(indent(items, ids)).toBe(items)
    }
  })

  test(`${kind}: copying returns selected subtree roots once in visible order`, () => {
    const items = freezeTree([
      item('outer', [
        item('selected-parent', [item('selected-child')]),
        item('wrapper', [item('deep-selected')]),
      ]),
      item('last-selected'),
    ])
    const result = copy(items, [
      'last-selected', 'selected-child', 'deep-selected', 'selected-parent', 'missing', 'deep-selected',
    ])
    expect(result.map(({ id }) => id)).toEqual(['selected-parent', 'deep-selected', 'last-selected'])
    expect(result[0]).toBe(items[0].children[0])
    expect(result[1]).toBe(items[0].children[1].children[0])
    expect(result[2]).toBe(items[1])
    expect(copy(items, [])).toEqual([])
    expect(copy(items, ['missing'])).toEqual([])
  })
}

test('plan backspace reuses untouched rows and the children moved to the merged row', () => {
  const items = freezeTree([
    item('parent', [item('before'), item('merge', [item('child')]), item('after')]),
    item('unrelated', [item('nested')]),
  ])
  const result = backspacePlanItemAtStart(items, 'merge')!
  const [merged, after] = result.items[0].children
  expect(merged.text).toBe('beforemerge')
  expect(merged.children[0]).toBe(items[0].children[1].children[0])
  expect(after).toBe(items[0].children[2])
  expect(result.items[1]).toBe(items[1])
})

test('plan and list backspace use the last nested descendant as the previous visible row', () => {
  const items = freezeTree([item('parent', [item('child', [item('deep')])]), item('next')])
  for (const backspace of [backspacePlanItemAtStart, backspaceListTemplateItemAtStart]) {
    const result = backspace(items, 'next')
    expect(result?.focusItemId).toBe('deep')
    expect(result?.focusOffset).toBe(4)
    expect(result?.items[0].children[0].children[0].text).toBe('deepnext')
    expect(result?.items).toHaveLength(1)
    expect(result?.items[0]).not.toBe(items[0])
    expect(result?.items[0].children[0].children[0]).not.toBe(items[0].children[0].children[0])
    expect((result?.items[0] as Item).futureField).toBe(items[0].futureField)
    expect(items[0].children[0].children[0].text).toBe('deep')
    expect(backspace(items, 'parent')).toBeNull()
    expect(backspace(items, 'missing')).toBeNull()
  }
})

for (const [startMinutes, endMinutes] of [[540, 600], [0, 60], [540, null], [null, 600]] as const) {
  test(`backspace below a blank timed task preserves its time (${startMinutes}, ${endMinutes})`, () => {
    const previous = { ...item('timed'), text: '', html: '', startMinutes, endMinutes }
    const current = { ...item('blank'), text: '', html: '' }
    const items = freezeTree([previous, current])

    const result = backspacePlanItemAtStart(items, current.id)

    expect(result?.items).toEqual([previous])
    expect(result?.operation).toEqual({ action: 'merge', previousId: previous.id, patch: { text: '', html: '' } })
    expect(result?.focusItemId).toBe(previous.id)
    expect(result?.focusOffset).toBe(0)
  })
}

test('template backspace visits options before descendants and returns to the next root', () => {
  const items = [item('parent', [item('child')]), item('empty'), item('next')]
  items[0].options.push({ id: 'second-option', text: 'second', html: 'second', probability: 100 })
  items[1].options = []
  freezeTree(items)

  const withinParent = backspaceTemplateOptionAtStart(items, 'parent', 'second-option')
  expect(withinParent?.focusOptionId).toBe('parent-option')
  expect(withinParent?.items[0].options[0].text).toBe('parentsecond')

  const toChild = backspaceTemplateOptionAtStart(items, 'child', 'child-option')
  expect(toChild?.focusOptionId).toBe('second-option')
  expect(toChild?.items[0].options[1].text).toBe('secondchild')

  const afterChild = backspaceTemplateOptionAtStart(items, 'next', 'next-option')
  expect(afterChild?.focusOptionId).toBe('child-option')
  expect(afterChild?.items[0].children[0].options[0].text).toBe('childnext')
  expect(backspaceTemplateOptionAtStart(items, 'parent', 'parent-option')).toBeNull()
  expect(backspaceTemplateOptionAtStart(items, 'missing', 'missing')).toBeNull()
})

test('backspace into a parent leaves the merged row\'s children where they were', () => {
  const items = freezeTree([item('parent', [item('merged', [item('inner-a'), item('inner-b')]), item('after')])])
  for (const result of [
    backspacePlanItemAtStart(items, 'merged'),
    backspaceListTemplateItemAtStart(items, 'merged'),
    backspaceTemplateOptionAtStart(items, 'merged', 'merged-option'),
  ]) {
    expect(result?.items[0].children.map(({ id }) => id)).toEqual(['inner-a', 'inner-b', 'after'])
  }
})

test('backspace never merges away a day-template row that has other alternatives', () => {
  const items = [item('above'), item('row')]
  items[1].options.push({ id: 'other', text: 'other', html: 'other', probability: 50 })
  freezeTree(items)
  expect(backspaceTemplateOptionAtStart(items, 'row', 'row-option')).toBeNull()
  // Its later alternatives still merge into the one before them.
  expect(backspaceTemplateOptionAtStart(items, 'row', 'other')?.items[1].options.map(({ text }) => text)).toEqual(['rowother'])
})
