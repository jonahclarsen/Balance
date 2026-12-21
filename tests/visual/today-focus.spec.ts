import { expect, test } from '@playwright/test'
import { createInitialState, createPlanItem } from '../../src/lib/planner'
import { openView } from '../helpers/navigation'

test('Option+F folds Today around the task at the caret or in the selection, and again restores', async ({ page }) => {
  const date = '2026-10-20'
  const now = `${date}T17:00:00Z`
  const task = (id: string, children: ReturnType<typeof createPlanItem>[] = []) => ({
    ...createPlanItem(id), id, children,
  })
  const state = createInitialState()
  state.activePlanDate = date
  state.plans = [{
    id: 'focus_plan', date, title: 'Synthetic day', dailyReminder: '',
    generatedFromTemplateId: null, createdAt: now,
    items: [
      task('first', [
        task('first-branch', [task('target', [task('target-first'), task('target-child', [task('target-grandchild')])])]),
        task('sibling-branch', [task('sibling-child')]),
      ]),
      task('second', [task('second-child', [task('second-grandchild')])]),
    ],
  }]
  state.todayTaskCollapses = [{ id: 'target-child', collapsed: true }, { id: 'second-child', collapsed: true }]
  await page.clock.setFixedTime(new Date(now))
  await page.addInitScript(state => localStorage.setItem('balance.appState.v1', JSON.stringify(state)), state)
  await page.goto('/')
  await openView(page, 'Today')

  const row = (id: string) => page.locator(`[data-plan-item-id="${id}"]`)
  const editor = row('target').locator('[data-plan-text-input]')
  await expect(row('sibling-child')).toHaveCount(1)
  await expect(row('second-child')).toHaveCount(1)
  await expect(row('target-grandchild')).toHaveCount(0)
  await editor.click()
  await expect(row('target-grandchild')).toHaveCount(0)

  // The physical key must work when macOS supplies ƒ as the character.
  await editor.evaluate(element => element.dispatchEvent(new KeyboardEvent('keydown', {
    key: 'ƒ', code: 'KeyF', altKey: true, bubbles: true, cancelable: true,
  })))
  await expect(row('target')).toBeVisible()
  await expect(editor).toBeFocused()
  // The task's whole subtree opens, even a branch that was collapsed.
  await expect(row('target-grandchild')).toBeVisible()
  await expect(row('sibling-branch')).toBeVisible()
  await expect(row('sibling-child')).toHaveCount(0)
  await expect(row('second-child')).toHaveCount(0)

  const expectUnfocused = async () => {
    await expect(row('target-child')).toBeVisible()
    await expect(row('target-grandchild')).toHaveCount(0)
    await expect(row('sibling-child')).toBeVisible()
    await expect(row('second-child')).toBeVisible()
    await expect(row('second-grandchild')).toHaveCount(0)
  }
  const expectFocused = async () => {
    await expect(row('target-grandchild')).toBeVisible()
    await expect(row('sibling-child')).toHaveCount(0)
    await expect(row('second-child')).toHaveCount(0)
  }

  // Pressing it again right away restores the collapses from before.
  await page.keyboard.press('Alt+f')
  await expectUnfocused()
  await expect(editor).toBeFocused()

  // The fold is one undo entry, and redo folds again.
  await page.keyboard.press('Alt+f')
  await expectFocused()
  await page.keyboard.press('ControlOrMeta+z')
  await expectUnfocused()
  await page.keyboard.press('ControlOrMeta+Shift+z')
  await expectFocused()
  await page.keyboard.press('Alt+f')
  await expectUnfocused()

  // Once collapses change, pressing it folds again instead of restoring.
  await page.keyboard.press('Alt+f')
  await expectFocused()
  await row('target-child').locator('[data-plan-text-input]').click()
  await page.keyboard.press('ControlOrMeta+r')
  await expect(row('target-grandchild')).toHaveCount(0)
  await editor.click()
  await page.keyboard.press('Alt+f')
  await expectFocused()

  const second = row('second').locator('[data-plan-text-input]')
  await second.click()
  await page.keyboard.press('Control+Shift+a')
  await expect(row('second')).toHaveClass(/\bselected\b/)
  await page.keyboard.press('Alt+f')
  await expect(row('first-branch')).toHaveCount(0)
  await expect(row('second')).toHaveClass(/\bselected\b/)
  await expect(row('second-grandchild')).toBeVisible()
})

test('Option+F always changes the folds, even when Today is already folded or no task has the caret', async ({ page }) => {
  const date = '2026-10-20'
  const now = `${date}T17:00:00Z`
  const task = (id: string, children: ReturnType<typeof createPlanItem>[] = []) => ({
    ...createPlanItem(id), id, children,
  })
  const state = createInitialState()
  state.activePlanDate = date
  state.plans = [{
    id: 'focus_plan', date, title: 'Synthetic day', dailyReminder: '',
    generatedFromTemplateId: null, createdAt: now,
    items: [
      task('first', [task('leaf-a'), task('leaf-b')]),
      task('second', [task('second-child', [task('second-grandchild')])]),
    ],
  }]
  // Already folded around the first task, with nothing to restore, as after a reload.
  state.todayTaskCollapses = [{ id: 'second', collapsed: true }, { id: 'second-child', collapsed: true }]
  await page.clock.setFixedTime(new Date(now))
  await page.addInitScript(state => localStorage.setItem('balance.appState.v1', JSON.stringify(state)), state)
  await page.goto('/')
  await openView(page, 'Today')

  const row = (id: string) => page.locator(`[data-plan-item-id="${id}"]`)
  const editor = (id: string) => row(id).locator('[data-plan-text-input]')
  await editor('leaf-a').click()
  await expect(row('second-child')).toHaveCount(0)
  await page.keyboard.press('Alt+f')
  await expect(row('second-grandchild')).toBeVisible()
  await page.keyboard.press('Alt+f')
  await expect(row('second-child')).toHaveCount(0)

  // A sibling needs the same folds, so the press there restores instead.
  await editor('leaf-b').click()
  await page.keyboard.press('Alt+f')
  await expect(row('second-grandchild')).toBeVisible()

  // Without the caret, it uses the task that last had it.
  await editor('leaf-b').evaluate(element => (element as HTMLElement).blur())
  await page.keyboard.press('Alt+f')
  await expect(row('second-child')).toHaveCount(0)
  await expect(row('leaf-b')).toBeVisible()
})

test('native undo of a fold rewinds only the collapses it set', async ({ page }) => {
  await page.route('**/today-focus-history', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><body></body>' }))
  await page.goto('/today-focus-history')
  const result = await page.evaluate(async () => {
    const runtime = window as any
    const database = {
      schemaVersion: 1, deviceId: 'synthetic-focus', localSequence: 0, activePlanDate: '2026-10-20', templates: [],
      plans: [{ id: 'plan', title: 'Synthetic day', createdAt: '2026-10-20T00:00:00Z', date: '2026-10-20', dailyReminder: '', items: [] }],
      todayTaskCollapses: [{ id: 'kept', collapsed: true }], operations: [],
    }
    let fold = ''
    runtime.isTauri = true
    runtime.__TAURI_INTERNALS__ = { invoke: async (command: string, args: any) => {
      if (command === 'read_app_state_changes') return { state: structuredClone(database) }
      if (command === 'persist_operation') {
        const operation = JSON.parse(args.operationJson)
        if (operation.payload.action === 'set_today_task_collapses' && operation.payload.undoable !== false) fold = operation.id
        database.localSequence = operation.sequence
        return true
      }
      if (command === 'undo_last_operation' || command === 'redo_last_operation') {
        if (args.expectedOperationId !== fold) throw new Error(`Unexpected history entry ${args.expectedOperationId}`)
        return JSON.stringify({ operationId: fold, localSequence: ++database.localSequence,
          canRedo: command === 'undo_last_operation', state: null })
      }
      throw new Error(`Unexpected command ${command}`)
    } }
    const path = '/src/lib/store.ts'
    const { plannerStore: store } = await import(/* @vite-ignore */ path)
    await store.ready
    const collapsed = () => {
      let ids: string[] = []
      store.subscribe((state: any) => {
        ids = state.todayTaskCollapses.filter((record: any) => record.collapsed !== false).map((record: any) => record.id).sort()
      })()
      return ids
    }
    store.setTodayTaskCollapses([['kept', false], ['folded', true]], { undoable: true })
    await store.flushPendingOperations()
    const folded = collapsed()
    store.setTodayTaskCollapses([['later', true]])
    await store.flushPendingOperations()
    await store.undo()
    const undone = collapsed()
    await store.redo()
    return { folded, undone, redone: collapsed() }
  })
  expect(result.folded).toEqual(['folded'])
  expect(result.undone).toEqual(['kept', 'later'])
  expect(result.redone).toEqual(['folded', 'later'])
})
