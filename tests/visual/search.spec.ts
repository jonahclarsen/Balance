import { expect, test } from '@playwright/test'
import { createInitialState, createNote, createNoteItem, createPlanItem } from '../../src/lib/planner'
import { generateDay, skipCalendarCheck } from '../helpers/navigation'

test.beforeEach(({ page }) => skipCalendarCheck(page))

test('search finds saved days, list history, and editable lists without Enter', async ({ page }) => {
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()

  await generateDay(page)
  await page.evaluate(() => {
    const key = 'balance.appState.v1'
    const state = JSON.parse(localStorage.getItem(key) || '{}')
    const now = new Date().toISOString()

    state.plans.push({
      id: 'search-day',
      date: '2025-01-02',
      title: 'Archived planning day',
      dailyReminder: 'Keep it searchable',
      generatedFromTemplateId: state.templates[0].id,
      createdAt: now,
      items: [{
        id: 'search-day-item',
        text: 'Review the obsidian notebook',
        html: 'Review the obsidian notebook',
        done: false,
        startMinutes: null,
        endMinutes: null,
        children: [],
      }],
    })

    state.listTemplates.push({
      id: 'search-list-template',
      name: 'Market errands',
      maxExpectedWords: 0,
      createdAt: now,
      updatedAt: now,
      items: [{
        id: 'search-list-template-item',
        text: 'Buy saffron',
        html: 'Buy saffron',
        probability: 100,
        children: [],
      }],
    })
    state.lists.push({
      id: 'search-list',
      date: '2025-01-03',
      listTemplateId: 'search-list-template',
      createdAt: now,
      items: [{
        id: 'search-list-item',
        text: 'Buy saffron',
        html: 'Buy saffron',
        done: false,
        startMinutes: null,
        endMinutes: null,
        children: [],
      }],
    })
    localStorage.setItem(key, JSON.stringify(state))
  })
  await page.reload()

  await page.getByRole('button', { name: /Search/ }).click()
  const search = page.getByRole('searchbox', { name: 'Search everything' })
  await search.fill('obsidian')
  await expect(page.getByRole('heading', { name: /Saved days/ })).toBeVisible()
  await expect(page.getByRole('button', { name: /Archived planning day/ })).toBeVisible()

  await page.getByRole('button', { name: /Archived planning day/ }).click()
  await expect(page.locator('.date-input')).toHaveValue('2025-01-02')
  await expect(page.getByText('Review the obsidian notebook')).toBeVisible()

  await page.getByRole('button', { name: /Search/ }).click()
  await page.getByRole('searchbox', { name: 'Search everything' }).fill('saffron')
  await expect(page.getByRole('heading', { name: /List History/ })).toBeVisible()
  await expect(page.locator('#search-group-list-template')).toContainText('Lists')

  const historyToggle = page.getByRole('button', { name: 'List History 1', exact: true })
  const listsToggle = page.getByRole('button', { name: 'Lists 1', exact: true })
  await historyToggle.click()
  await expect(historyToggle).toHaveAttribute('aria-expanded', 'false')
  await expect(page.locator('#search-group-results-list .search-result')).toHaveCount(0)
  await search.press('ArrowDown')
  await expect(page.locator('#search-group-results-list-template .search-result')).toHaveClass(/selected/)

  await listsToggle.click()
  await search.press('ArrowDown')
  await search.press('Enter')
  await expect(page.getByRole('dialog', { name: 'Search Balance' })).toBeVisible()
  await expect(page.locator('.search-result')).toHaveCount(0)

  await historyToggle.focus()
  await historyToggle.press('Enter')
  await expect(historyToggle).toHaveAttribute('aria-expanded', 'true')
  await expect(page.locator('#search-group-results-list .search-result')).toBeVisible()
  await historyToggle.press('Space')
  await expect(historyToggle).toHaveAttribute('aria-expanded', 'false')

  await search.fill('wake up')
  await expect(page.getByRole('heading', { name: /Day templates/ })).toBeVisible()
  await search.fill('saffron')
  await expect(historyToggle).toHaveAttribute('aria-expanded', 'false')
  await listsToggle.click()
  await search.press('Enter')
  await expect(page.getByRole('dialog', { name: 'Search Balance' })).toHaveCount(0)
  await expect(page.getByRole('textbox', { name: 'List name', exact: true })).toHaveValue('Market errands')
})

test('search finds readable text in retained task history', async ({ page }) => {
  await page.goto('/')
  await page.evaluate(() => {
    const entries = [{
      historyId: 'history-deleted-kumquat',
      operationId: 'delete-kumquat',
      operationType: 'delete_plan_item',
      sequence: 42,
      undone: false,
      createdAtMs: Date.parse('2026-08-19T18:30:00Z'),
      timestamp: '2026-08-19T18:30:00Z',
      restoredItemCount: 1,
      preview: 'Buy the secret kumquat',
      undoJson: JSON.stringify({
        type: 'insert_plan_item_at',
        payload: { item: { id: 'deleted-item', text: 'Buy the secret kumquat', children: [] } },
      }),
    }]
    const emptyInspection = JSON.stringify({ operations: [], historyEntries: [], plans: [] })
    const invoke = async (command: string) => {
      if (command === 'search_recovery_history') return JSON.stringify({
        entries: [{
          historyId: entries[0].historyId,
          operationType: entries[0].operationType,
          createdAtMs: entries[0].createdAtMs,
          timestamp: entries[0].timestamp,
          preview: entries[0].preview,
        }],
      })
      if (command === 'list_recovery_entries') return JSON.stringify({ entries })
      if (command === 'list_metadata') return JSON.stringify({ entries: [] })
      if (command === 'inspect_database') return emptyInspection
      if (command === 'get_database_maintenance_status') return null
      throw new Error(`Unexpected test command: ${command}`)
    }
    Object.assign(window, { isTauri: true, __TAURI_INTERNALS__: { invoke } })
  })
  await page.getByRole('button', { name: /Search/ }).click()
  await page.getByRole('searchbox', { name: 'Search everything' }).fill('secret kumquat')

  await expect(page.getByRole('heading', { name: /Earlier versions & removed items/ })).toBeVisible()
  const historyResult = page.getByRole('button', { name: /Removed content/ })
  await expect(historyResult).toContainText('Buy the secret kumquat')

  await historyResult.click()
  await expect(page.getByRole('heading', { name: 'Recovery history' })).toBeVisible()
  await expect(page.locator('[data-recovery-history-id="history-deleted-kumquat"]')).toContainText('Buy the secret kumquat')
})

test('search finds trashed ideas, trashed notes and archived projects and opens them', async ({ page }) => {
  const state = createInitialState()
  const now = '2026-10-20T17:00:00Z'
  state.ideaBuckets = [{ id: 'bucket_trash', kind: 'trash', items: [{ ...createPlanItem('Carve a medlar spoon'), id: 'trashed_idea', bucketedAt: now }] }]
  state.notes = [{ ...createNote('Binned medlar recipe'), id: 'binned', deletedAt: now, items: [createNoteItem('Medlar jelly')] }]
  state.projects = [{ id: 'archived_project', name: 'Medlar grove', description: '', color: '#888', archived: true, archivedAt: now, createdAt: now, updatedAt: now }]
  await page.clock.setFixedTime(new Date(now))
  await page.addInitScript((seed) => {
    if (!localStorage.getItem('balance.appState.v1')) localStorage.setItem('balance.appState.v1', JSON.stringify(seed))
  }, state)
  await page.goto('/')

  const dialog = page.getByRole('dialog', { name: 'Search Balance' })
  const search = dialog.getByRole('searchbox', { name: 'Search everything' })
  await page.getByRole('button', { name: /Search/ }).click()
  await search.fill('medlar')
  await expect(dialog.getByRole('heading', { name: /Ideas/ })).toBeVisible()
  await expect(dialog.getByRole('button', { name: /Binned medlar recipe, Note · Trash/ })).toBeVisible()
  await expect(dialog.getByRole('button', { name: /Medlar grove, Project · Archived/ })).toBeVisible()

  await dialog.getByRole('button', { name: /Carve a medlar spoon, Idea · Trash/ }).click()
  await expect(dialog).toHaveCount(0)
  await expect(page.locator('[data-idea-pane="trash"] [data-plan-item-id="trashed_idea"]')).toBeVisible()

  await page.getByRole('button', { name: /Search/ }).click()
  await search.fill('medlar jelly')
  await dialog.getByRole('button', { name: /Binned medlar recipe/ }).click()
  await expect(page.getByRole('heading', { name: 'Binned medlar recipe', exact: true })).toBeVisible()
  await expect(page.locator('.notes-trash-open')).toHaveCount(1)
})

test('Enter right after typing opens a match for the new words, not the last results', async ({ page }) => {
  const state = createInitialState()
  state.notes = [{ ...createNote('Quince notes'), id: 'quince' }, { ...createNote('Damson notes'), id: 'damson' }]
  await page.addInitScript((seed) => localStorage.setItem('balance.appState.v1', JSON.stringify(seed)), state)
  await page.goto('/')
  await page.getByRole('button', { name: /Search/ }).click()
  const dialog = page.getByRole('dialog', { name: 'Search Balance' })
  const search = dialog.getByRole('searchbox', { name: 'Search everything' })
  await search.fill('quince')
  await expect(dialog.getByRole('button', { name: /Open Quince notes/ })).toBeVisible()
  // Both events land inside the pause before a search runs.
  await search.evaluate((input: HTMLInputElement) => {
    input.value = 'damson'
    input.dispatchEvent(new InputEvent('input', { bubbles: true }))
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
  })
  await expect(page.getByLabel('Note title')).toHaveValue('Damson notes')
})
