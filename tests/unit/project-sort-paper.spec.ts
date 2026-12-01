import { expect, test } from '@playwright/test'
import { layoutSheet, syncSortProjects, type ProjectSort } from '../../src/lib/projectSort'
import type { Project } from '../../src/lib/types'

const measure = (value: string) => [...value].length * 13
const make = (titles: string[]): ProjectSort => ({
  id: 'synthetic',
  startedAt: '2026-09-08T12:00:00Z',
  slips: titles.map((title, i) => ({ id: String(i), title })),
  strokes: [],
})

test('long words and titles wrap, live drafts reconcile with ready-cut slips, saved snapshots retain original lettering', () => {
  const draft = make(['Very long title '.repeat(8), 'x'.repeat(80), 'Short'])
  const sheet = layoutSheet(draft.slips, measure)
  for (const block of sheet.blocks.slice(0, 2)) {
    expect(block.lines.length).toBeGreaterThan(1)
    expect(block.lines.every((line) => measure(line) <= 217)).toBe(true)
  }
  const projects = [
    { id: '0', name: 'Renamed' },
    { id: '1', name: 'Closed', completedAt: draft.startedAt },
    { id: '3', name: 'New' },
  ] as Project[]
  const next = syncSortProjects({ ...draft, strokes: [{ id: 'old', points: [[0, 0], [1, 1]] }] }, projects, measure)
  expect(next.slips.map((s) => s.title)).toEqual(['Renamed', 'New'])
  expect(next.slips.every((s) => s.outline && s.outline.length >= 3)).toBe(true)
  expect(next.strokes).toEqual([])
  expect(syncSortProjects(next, projects, measure)).toBe(next)
  const saved = { ...draft, savedAt: draft.startedAt }
  expect(syncSortProjects(saved, projects, measure)).toBe(saved)
})
