import { expect, test } from '@playwright/test'
import { projectRootTask, projectTasks, projectTasksText, tasksFromDescription, withProjectTasks } from '../../src/lib/projectTasks'
import type { PlanItem, Project } from '../../src/lib/types'

const project = (patch: Partial<Project> = {}): Project => ({ id: 'project', name: 'Project', description: '', color: '#336699', archived: false, createdAt: '', updatedAt: '', ...patch })
const outline = (items: PlanItem[]): unknown[] => items.map((item) => item.children.length ? [item.text, outline(item.children)] : item.text)

test('paragraphs, bullets and indentation each become tasks', () => {
  const tasks = tasksFromDescription('project', 'Plan\n\n- Seeds\n  - Tomatoes\n    - Roma\n- Soil\n  and compost\n1. Dig\nLast')
  expect(outline(tasks)).toEqual(['Plan', ['Seeds', [['Tomatoes', ['Roma']]]], 'Soil\nand compost', 'Dig', 'Last'])
})

test('checklists keep what was checked', () => {
  const tasks = tasksFromDescription('project', '[x] Done\n[ ] Open')
  expect(tasks.map(({ text, done }) => [text, done])).toEqual([['Done', true], ['Open', false]])
})

test('devices converting the same description agree on task ids, and an empty one has none', () => {
  const ids = () => tasksFromDescription('project', 'One\nTwo').map(({ id }) => id)
  expect(ids()).toEqual(ids())
  expect(new Set(ids()).size).toBe(2)
  expect(tasksFromDescription('project', ' \n ')).toEqual([])
})

test('editing retires the description, and one written later by an older version is added', () => {
  const old = project({ description: 'One', descriptionHtml: 'One' })
  expect(projectRootTask(old)).toMatchObject({ id: 'project', text: 'Project', done: false })
  const edited = withProjectTasks(old, projectTasks(old))
  expect(edited).toMatchObject({ description: '', items: [{ text: 'One' }] })
  expect(edited.descriptionHtml).toBeUndefined()
  // The same text arriving again adds nothing; new text does.
  expect(outline(projectTasks({ ...edited, description: 'One' }))).toEqual(['One'])
  expect(projectTasksText({ ...edited, description: 'Two' })).toBe('One\nTwo')
})
