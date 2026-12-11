import { expect, test, type Page } from '@playwright/test'
import { todayISO } from '../../src/lib/planner'
import { createGoal as makeGoal } from '../../src/lib/goals'
import { generateDay, openView, primaryNavigation, skipCalendarCheck } from '../helpers/navigation'

test.beforeEach(({ page }) => skipCalendarCheck(page))

const playwrightOrigin = `http://127.0.0.1:${process.env.PLAYWRIGHT_PORT ?? '5123'}`

async function selectDeviceThemeForTest(page: import('@playwright/test').Page, themeId: string) {
  await page.evaluate((selectedThemeId) => localStorage.setItem('balance:deviceAppearance.v1', JSON.stringify({
    version: 1,
    themeId: selectedThemeId,
    randomThemeStartDate: '',
    doneTintColor: '',
    checkboxColor: '',
  })), themeId)
  await page.reload()
}

test.beforeEach(async ({ page }) => {
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()
})

// A fresh workspace already holds the starter "Recommit to Default day" goal,
// so tests address the goal they created rather than the first card.
function goalCard(page: import('@playwright/test').Page, name: string) {
  return page.locator('.goal-card', { has: page.getByLabel(`Goal name: ${name}`) })
}

async function openGoalsFromRhythm(page: import('@playwright/test').Page) {
  const panel = page.locator('.goal-history-panel')
  await expect(panel.getByRole('button', { name: 'Manage goals' })).toHaveCount(0)
  const goalsButton = panel.getByRole('button', { name: 'Goals', exact: true })
  await goalsButton.click()
}

test('goals warn when their inserted name does not match any configured term', async ({ page }) => {
  await openGoalsFromRhythm(page)
  const warning = page.getByText('Goal name doesn’t match any term, so its inserted item won’t match.')
  const newTerms = page.getByLabel('New goal matching terms')

  await page.getByLabel('New goal name').fill('Write music')
  await newTerms.fill('beat')
  await expect(warning).toBeVisible()
  await expect(newTerms).toHaveClass(/goal-rules-editor-mismatch/)

  await newTerms.fill('music, beat')
  await expect(warning).toHaveCount(0)
  await page.getByRole('button', { name: 'Add goal', exact: true }).click()

  const savedTerms = page.getByLabel('Matching terms for Write music')
  await savedTerms.fill('beat')
  await expect(warning).toBeVisible()
  await expect(savedTerms).toHaveClass(/goal-rules-editor-mismatch/)

  await page.getByLabel('Goal name: Write music').fill('Write beat')
  await expect(warning).toHaveCount(0)
})

test('undo inside the Add-a-goal draft form undoes typing instead of the last saved change', async ({ page }) => {
  await openGoalsFromRhythm(page)
  const newName = page.getByLabel('New goal name')
  const newTerms = page.getByLabel('New goal matching terms')

  await newName.fill('Write music')
  await newTerms.fill('beat')
  await page.getByRole('button', { name: 'Add goal', exact: true }).click()
  const savedName = page.getByLabel('Goal name: Write music')
  await expect(savedName).toBeVisible()

  await newName.click()
  await newName.pressSequentially('Strenuos')
  await expect(newName).toHaveText('Strenuos')
  await newName.press('ControlOrMeta+z')
  await expect(newName).not.toHaveText('Strenuos')
  await expect(savedName).toBeVisible()

  await newName.press('ControlOrMeta+Shift+z')
  await expect(newName).toHaveText('Strenuos')
  await expect(savedName).toBeVisible()

  // Adding the goal resets the draft, so undo returns to app history.
  await newTerms.fill('lift')
  await newName.press('Enter')
  const addedName = page.getByLabel('Goal name: Strenuos')
  await expect(addedName).toBeVisible()
  await newName.press('ControlOrMeta+z')
  await expect(addedName).toHaveCount(0)
  await expect(savedName).toBeVisible()
  await newName.press('ControlOrMeta+Shift+z')
  await expect(addedName).toBeVisible()
})

test('pasting a link over selected new goal name text keeps it linked on the goal', async ({ page }) => {
  await openGoalsFromRhythm(page)
  const newName = page.getByLabel('New goal name')
  await newName.fill('Practice piano')
  await newName.evaluate((element) => {
    const range = document.createRange()
    range.setStart(element.firstChild!, 9)
    range.setEnd(element.firstChild!, 14)
    document.getSelection()?.removeAllRanges()
    document.getSelection()?.addRange(range)
    const clipboard = new DataTransfer()
    clipboard.setData('text/plain', 'spotify://playlist/abc')
    element.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: clipboard }))
  })
  await page.getByLabel('New goal matching terms').fill('piano')
  await newName.press('Enter')

  const savedName = page.getByLabel('Goal name: Practice piano')
  await expect(savedName.getByRole('link', { name: 'piano' })).toHaveAttribute('href', 'spotify://playlist/abc')
  await expect(newName).toHaveText('')
})

test('Cmd+Enter in either new goal field adds the goal and clears the form', async ({ page }) => {
  await openGoalsFromRhythm(page)
  const newName = page.getByLabel('New goal name')
  const newTerms = page.getByLabel('New goal matching terms')

  await newName.fill('Swim laps')
  await newTerms.fill('swim')
  await newTerms.press('ControlOrMeta+Enter')
  await expect(page.getByLabel('Goal name: Swim laps')).toBeVisible()
  await expect(newName).toHaveText('')
  await expect(newTerms).toHaveText('')

  await newName.fill('Read')
  await newTerms.fill('read')
  await newName.press('ControlOrMeta+Enter')
  await expect(page.getByLabel('Goal name: Read')).toBeVisible()
  await expect(newTerms).toHaveText('')
})

test('a new goal receives the color previewed by the add button and has no color editor', async ({ page }) => {
  await openGoalsFromRhythm(page)
  const addButton = page.getByRole('button', { name: 'Add goal', exact: true })
  const previewHue = await addButton.evaluate((button) =>
    Number(getComputedStyle(button).getPropertyValue('--goal-hue')),
  )

  await createGoal(page, 'Exercise', 3, 'lift, swim')

  await expect.poll(() => page.evaluate(() => {
    const state = JSON.parse(localStorage.getItem('balance.appState.v1') || '{}')
    const goal = state.goals.find((candidate: { name: string }) => candidate.name === 'Exercise')
    return { hue: goal.hue, lightness: goal.lightness }
  })).toEqual({ hue: previewHue, lightness: 50 })
  const accent = goalCard(page, 'Exercise').locator('.goal-card-accent')
  await expect(accent).toBeVisible()
  await expect.poll(() => accent.evaluate(element =>
    Number(getComputedStyle(element).getPropertyValue('--goal-hue')),
  )).toBe(previewHue)
  await expect(page.getByLabel('New goal color')).toHaveCount(0)
  await expect(page.getByLabel('Color for Exercise')).toHaveCount(0)

  const nextHue = await addButton.evaluate((button) =>
    Number(getComputedStyle(button).getPropertyValue('--goal-hue')),
  )
  expect(nextHue).not.toBe(previewHue)
})

test('the mobile goal search stays compact without goal color controls', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'mobile', 'Mobile-only interaction')
  await page.setViewportSize({ width: 360, height: 760 })
  await createGoal(page, 'Exercise', 3, 'lift, swim')

  const search = page.locator('.goal-search-input')
  expect((await search.boundingBox())?.height).toBeLessThanOrEqual(44)
  await expect(page.getByLabel('Color for Exercise')).toHaveCount(0)
})

test('goal stats open beside search and adapt their date range', async ({ page }) => {
  await createGoal(page, 'Exercise', 3, 'lift, swim')

  const statsButton = page.getByRole('button', { name: 'Stats', exact: true })
  const search = page.locator('.goal-search-input')
  const [statsBounds, searchBounds] = await Promise.all([
    statsButton.boundingBox(),
    search.boundingBox(),
  ])
  expect(statsBounds).not.toBeNull()
  expect(searchBounds).not.toBeNull()
  expect(statsBounds!.x + statsBounds!.width).toBeLessThanOrEqual(searchBounds!.x)
  await expect(statsButton.locator('kbd')).toBeVisible()
  await expect(statsButton.locator('kbd')).toContainText('S')
  await expect(statsButton).toHaveAttribute('aria-keyshortcuts', /S/)

  await statsButton.click()
  const dialog = page.getByRole('dialog', { name: 'Goal statistics' })
  await expect(dialog).toBeVisible()
  await expect(dialog.getByRole('button', { name: '90 days' })).toHaveAttribute('aria-pressed', 'true')
  await expect(dialog.getByRole('img', { name: /90-day overdue history/ })).toBeVisible()
  await expect(dialog.getByRole('img', { name: /Goal deadline outlook/ })).toBeVisible()
  await expect(dialog.getByRole('img', { name: /Goal completions by weekday/ })).toBeVisible()
  await expect(dialog.getByRole('heading', { name: 'When goals are next due' })).toBeVisible()
  await expect(dialog.getByRole('heading', { name: 'Goal completion by day of the week' })).toBeVisible()
  await expect(dialog.getByText('When active goals next come due')).toHaveCount(0)
  await expect(dialog.getByText('Progress by day of the week')).toHaveCount(0)
  await expect(dialog.getByText('Needs attention')).toHaveCount(0)
  await expect(dialog.getByText('Most completions')).toHaveCount(0)
  await expect(dialog.locator('.summary-grid')).toHaveCount(0)
  await expect(dialog.getByText('Health and progress across all goals.')).toHaveCount(0)
  await expect(dialog.getByText('Active goal cadence')).toHaveCount(0)
  await expect(dialog.getByText('Each bar is the number of goals completed that day')).toHaveCount(0)
  await expect(dialog.locator('.line-y-axis')).toBeVisible()
  await expect(dialog.locator('.chart-card').filter({ hasText: 'Completion activity' }).locator('.chart-y-axis')).toBeVisible()

  await dialog.getByRole('button', { name: '30 days' }).click()
  await expect(dialog.getByRole('button', { name: '30 days' })).toHaveAttribute('aria-pressed', 'true')
  await expect(dialog.getByRole('img', { name: /30-day overdue history/ })).toBeVisible()

  await dialog.locator('.line-hit-targets button').nth(15).hover()
  const overdueTooltip = dialog.locator('.line-chart .chart-tooltip')
  await expect(overdueTooltip).toContainText('goals overdue')
  const [overdueTooltipBounds, overdueMarkerBounds] = await Promise.all([
    overdueTooltip.boundingBox(),
    dialog.locator('.line-chart .point-marker').boundingBox(),
  ])
  expect(overdueTooltipBounds).not.toBeNull()
  expect(overdueMarkerBounds).not.toBeNull()
  expect(
    overdueTooltipBounds!.x >= overdueMarkerBounds!.x + overdueMarkerBounds!.width ||
    overdueTooltipBounds!.x + overdueTooltipBounds!.width <= overdueMarkerBounds!.x,
  ).toBe(true)
  const completionChart = dialog.locator('.chart-card').filter({ hasText: 'Completion activity' })
  await completionChart.locator('.bars button').nth(15).hover()
  await expect(completionChart.locator('.chart-tooltip')).toContainText('goals completed')
  const deadlineChart = dialog.locator('.chart-card').filter({ hasText: 'When goals are next due' })
  await expect(deadlineChart.locator('.chart-x-axis')).toContainText('Today')
  await expect(deadlineChart.locator('.chart-x-axis')).toContainText('1 day')
  await expect(deadlineChart.locator('.chart-x-axis')).toContainText('7 days')
  await expect(deadlineChart.locator('.bars button')).toHaveCount(10)
  await deadlineChart.locator('.bars button').nth(1).hover()
  await expect(deadlineChart.locator('.chart-tooltip')).toContainText(/goal/)

  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)

  await page.keyboard.press('Meta+S')
  await expect(dialog).toBeVisible()
  await page.keyboard.press('Escape')

  await page.keyboard.press('Shift+/')
  const shortcuts = page.getByRole('dialog', { name: 'Keyboard shortcuts' })
  await expect(shortcuts.getByText('Open Goal Stats (while in Goals)', { exact: true })).toBeVisible()
})

test('the goal rhythm search clear button remains visible without focus on mobile', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'mobile', 'Mobile-only interaction')

  const search = page.getByRole('searchbox', { name: 'Search goals' })
  const clearSearch = page.getByRole('button', { name: 'Clear goal search' })

  await search.fill('exercise')
  await search.blur()
  await expect(clearSearch).toBeVisible()

  await clearSearch.click()
  await expect(search).toHaveValue('')
  await expect(clearSearch).toHaveCount(0)
})



test('goal cards show completion history for the most recent 14 days', async ({ page }, testInfo) => {
  if (testInfo.project.name === 'desktop') await page.setViewportSize({ width: 1600, height: 900 })
  const currentDate = todayISO()
  const timestamp = new Date().toISOString()
  const completionDates = [addDays(currentDate, -10), addDays(currentDate, -4), currentDate]

  await page.evaluate(
    ({ currentDate, timestamp, completionDates }) => {
      const state = JSON.parse(localStorage.getItem('balance.appState.v1') || '{}')
      state.goals = [{
        id: 'goal_recent_history',
        name: 'Exercise',
        nameHtml: 'Exercise',
        cadenceDays: 3,
        matchTerms: ['exercise'],
        matchTermsHtml: 'exercise',
        hue: 165,
        lightness: 50,
        activityPeriods: [{ startDate: addDaysInBrowser(currentDate, -20), endDate: null }],
        createdAt: timestamp,
        updatedAt: timestamp,
      }]
      state.goalCompletions = completionDates.map((date) => ({
        goalId: 'goal_recent_history',
        date,
        itemIds: [`item_${date}`],
        matchedTerms: ['exercise'],
        computedAt: timestamp,
      }))
      localStorage.setItem('balance.appState.v1', JSON.stringify(state))

      function addDaysInBrowser(date: string, days: number) {
        const parsed = new Date(`${date}T12:00:00`)
        parsed.setDate(parsed.getDate() + days)
        const year = parsed.getFullYear()
        const month = String(parsed.getMonth() + 1).padStart(2, '0')
        const day = String(parsed.getDate()).padStart(2, '0')
        return `${year}-${month}-${day}`
      }
    },
    { currentDate, timestamp, completionDates },
  )
  await page.reload()
  if (testInfo.project.name === 'mobile') {
    await page.getByRole('button', { name: 'Open navigation' }).click()
    await page
      .getByRole('complementary', { name: 'Primary navigation drawer' })
      .getByRole('button', { name: 'Goals', exact: true })
      .click()
  } else {
    await openView(page, 'Goals')
  }

  const history = page.getByRole('region', {
    name: 'Recent 14-day history for Exercise: 3 completions',
  })
  const days = history.locator('.goal-recent-day')
  await expect(history).toBeVisible()
  await expect(days).toHaveCount(14)
  await expect(days.locator('.goal-recent-day-tooltip')).toHaveCount(14)
  await expect(days.first()).toHaveAttribute('data-goal-date', addDays(currentDate, -13))
  await expect(days.last()).toHaveAttribute('data-goal-date', currentDate)
  for (const date of completionDates) {
    await expect(history.locator(`[data-goal-date="${date}"]`)).toHaveClass(/completed/)
  }
  const deadlineDay = history.locator(`[data-goal-date="${addDays(currentDate, -7)}"]`)
  await expect(deadlineDay).toHaveClass(/overdue/)
  await expect(deadlineDay.locator('.goal-cell-mark.overdue-mark svg')).toBeVisible()
  const overdueDay = history.locator(`[data-goal-date="${addDays(currentDate, -6)}"]`)
  await expect(overdueDay).toHaveClass(/overdue/)
  await expect(overdueDay.locator('.goal-cell-mark.overdue-mark svg')).toBeVisible()
  const markOffsets = await page.locator('.goal-recent-day.overdue, .goal-day-cell.overdue').evaluateAll((cells) =>
    cells.filter((cell) => cell.getBoundingClientRect().width > 0).map((cell) => {
      const box = cell.getBoundingClientRect()
      const mark = cell.querySelector('svg')!.getBoundingClientRect()
      return Math.max(
        Math.abs(mark.x + mark.width / 2 - box.x - box.width / 2),
        Math.abs(mark.y + mark.height / 2 - box.y - box.height / 2),
      )
    }),
  )
  expect(markOffsets.length).toBeGreaterThan(0)
  expect(Math.max(...markOffsets)).toBeLessThanOrEqual(1)
  await expect(history.locator(`[data-goal-date="${currentDate}"]`)).toHaveClass(/today/)
  const historyBox = await history.boundingBox()
  const rulesBox = await page.getByLabel('Matching terms for Exercise').boundingBox()
  const savedCompletionBox = await page.locator('.goal-card-meta:not(.goal-card-due)').boundingBox()
  const footerBox = await page.locator('.goal-card-footer').boundingBox()
  expect(historyBox).not.toBeNull()
  expect(rulesBox).not.toBeNull()
  expect(savedCompletionBox).not.toBeNull()
  expect(footerBox).not.toBeNull()
  expect(Math.abs(savedCompletionBox!.x - footerBox!.x)).toBeLessThanOrEqual(2)
  if (testInfo.project.name === 'desktop') {
    expect(historyBox!.x).toBeGreaterThan(rulesBox!.x + rulesBox!.width)
    const rulesBottom = rulesBox!.y + rulesBox!.height
    const historyBottom = historyBox!.y + historyBox!.height
    expect(Math.abs(historyBottom - rulesBottom)).toBeLessThanOrEqual(2)
  } else {
    expect(historyBox!.y).toBeGreaterThan(rulesBox!.y + rulesBox!.height)
  }
  expect(savedCompletionBox!.y).toBeGreaterThan(historyBox!.y + historyBox!.height)
  const targetDate = addDays(currentDate, -4)
  const targetDay = history.locator(`[data-goal-date="${targetDate}"]`)
  await targetDay.hover()
  await expect(targetDay.locator('.goal-recent-day-tooltip')).toBeVisible()
  await expect(targetDay).toHaveAttribute('aria-label', /Open .+ in Today view: completed/)
  await page.screenshot({
    path: `artifacts/visual-smoke/${testInfo.project.name}-goal-recent-history.png`,
    fullPage: true,
  })
  await targetDay.click()
  await expect(page.getByLabel('Day date')).toHaveValue(targetDate)
  await expect(history).toHaveCount(0)
})

test('goal matching terms preserve rich text and turn a pasted URL into a link', async ({ page }) => {
  await createGoal(page, 'Exercise', 3, 'lift, swim')

  const editor = page.getByRole('textbox', { name: 'Matching terms for Exercise' })
  await editor.evaluate((element) => {
    const text = element.firstChild
    if (!text) throw new Error('Expected matching-term text')

    element.focus()
    const range = document.createRange()
    range.setStart(text, 0)
    range.setEnd(text, 4)
    const selection = document.getSelection()
    selection?.removeAllRanges()
    selection?.addRange(range)

    const clipboard = new DataTransfer()
    clipboard.setData('text/plain', 'https://example.com/exercise')
    element.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: clipboard }))
  })

  const link = editor.getByRole('link', { name: 'lift' })
  await expect(link).toHaveAttribute('href', 'https://example.com/exercise')
  await expect
    .poll(() =>
      page.evaluate(() => {
        const state = JSON.parse(localStorage.getItem('balance.appState.v1') || '{}')
        const goal = state.goals?.find((candidate: { name: string }) => candidate.name === 'Exercise')
        return { matchTerms: goal?.matchTerms, matchTermsHtml: goal?.matchTermsHtml }
      }),
    )
    .toEqual({
      matchTerms: ['lift', 'swim'],
      matchTermsHtml: '<a href="https://example.com/exercise" target="_blank" rel="noreferrer">lift</a>, swim',
    })

  await page.reload()
  await openView(page, 'Goals')
  await expect(page.getByRole('textbox', { name: 'Matching terms for Exercise' }).getByRole('link', { name: 'lift' })).toBeVisible()
})

test('goal urgency order updates on the next Goals page visit', async ({ page }) => {
  const currentDate = todayISO()
  const timestamp = new Date().toISOString()

  await page.evaluate(
    ({ currentDate, timestamp }) => {
      const state = JSON.parse(localStorage.getItem('balance.appState.v1') || '{}')
      state.plans = [
        {
          id: 'plan_today',
          date: currentDate,
          title: 'Today',
          dailyReminder: '',
          generatedFromTemplateId: null,
          createdAt: timestamp,
          items: [
            {
              id: 'item_alpha',
              text: 'alpha',
              html: 'alpha',
              done: true,
              startMinutes: null,
              endMinutes: null,
              children: [],
            },
          ],
        },
      ]
      state.goals = [
        {
          id: 'goal_edit',
          name: 'Edit me',
          nameHtml: 'Edit me',
          cadenceDays: 3,
          matchTerms: ['alpha'],
          matchTermsHtml: 'alpha',
          hue: 180,
          lightness: 50,
          activityPeriods: [{ startDate: currentDate, endDate: null }],
          createdAt: timestamp,
          updatedAt: timestamp,
        },
        {
          id: 'goal_other',
          name: 'Other goal',
          nameHtml: 'Other goal',
          cadenceDays: 3,
          matchTerms: ['other'],
          matchTermsHtml: 'other',
          hue: 240,
          lightness: 50,
          activityPeriods: [{ startDate: currentDate, endDate: null }],
          createdAt: timestamp,
          updatedAt: timestamp,
        },
      ]
      state.goalCompletions = [
        {
          goalId: 'goal_edit',
          date: currentDate,
          itemIds: ['item_alpha'],
          matchedTerms: ['alpha'],
          computedAt: timestamp,
        },
      ]
      localStorage.setItem('balance.appState.v1', JSON.stringify(state))
    },
    { currentDate, timestamp },
  )
  await page.reload()
  await navigateTo(page, 'Goals')

  const cards = page.locator('.goal-card')
  const goalCardOrder = () => cards.evaluateAll((elements) => elements.map((element) => element.dataset.goalId))
  await expect.poll(goalCardOrder).toEqual(['goal_other', 'goal_edit'])

  const editor = page.getByRole('textbox', { name: 'Matching terms for Edit me' })
  await editor.fill('beta')

  await expect(editor).toBeFocused()
  await expect.poll(goalCardOrder).toEqual(['goal_other', 'goal_edit'])

  await editor.press('Tab')
  await expect.poll(goalCardOrder).toEqual(['goal_other', 'goal_edit'])

  await navigateTo(page, 'Today')
  await navigateTo(page, 'Goals')
  await expect.poll(goalCardOrder).toEqual(['goal_edit', 'goal_other'])
})

test('goal names preserve rich text and turn a pasted URL into a link', async ({ page }) => {
  await createGoal(page, 'Exercise daily', 3, 'lift, swim')

  const editor = page.getByRole('textbox', { name: 'Goal name: Exercise daily' })
  await editor.evaluate((element) => {
    const text = element.firstChild
    if (!text) throw new Error('Expected goal-name text')

    element.focus()
    const range = document.createRange()
    range.setStart(text, 0)
    range.setEnd(text, 8)
    const selection = document.getSelection()
    selection?.removeAllRanges()
    selection?.addRange(range)

    const clipboard = new DataTransfer()
    clipboard.setData('text/plain', 'https://example.com/exercise')
    element.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: clipboard }))
  })

  const link = editor.getByRole('link', { name: 'Exercise' })
  await expect(link).toHaveAttribute('href', 'https://example.com/exercise')
  await expect
    .poll(() =>
      page.evaluate(() => {
        const state = JSON.parse(localStorage.getItem('balance.appState.v1') || '{}')
        const goal = state.goals?.find((candidate: { name: string }) => candidate.name === 'Exercise daily')
        return { name: goal?.name, nameHtml: goal?.nameHtml }
      }),
    )
    .toEqual({
      name: 'Exercise daily',
      nameHtml: '<a href="https://example.com/exercise" target="_blank" rel="noreferrer">Exercise</a> daily',
    })

  await page.reload()
  await openView(page, 'Goals')
  await expect(page.getByRole('textbox', { name: 'Goal name: Exercise daily' }).getByRole('link', { name: 'Exercise' })).toBeVisible()
})

test('goal rhythm catches up after live goal-name editing pauses', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop', 'Desktop goal-form navigation is covered here')
  await createGoal(page, 'Exercise', 3, 'lift, swim')

  await page.getByRole('textbox', { name: 'Goal name: Exercise' }).fill('Daily exercise')

  await navigateTo(page, 'Today')
  const rhythm = page.getByRole('region', { name: 'Goal history' })
  await expect(rhythm.locator('.goal-history-name', { hasText: 'Daily exercise' })).toBeVisible({ timeout: 8_000 })
})

test('goal rhythm only renders on Today', async ({ page }) => {
  const rhythm = page.getByRole('region', { name: 'Goal history' })
  await expect(rhythm).toBeVisible()

  await openGoalsFromRhythm(page)
  await expect(page.getByLabel('New goal name')).toBeVisible()
  await expect(rhythm).toHaveCount(0)

  await navigateTo(page, 'Today')
  await expect(rhythm).toBeVisible()
})

test('goal rhythm marks past days with unchecked tasks with a red X', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop', 'Goal Rhythm date heads are desktop-only')
  await page.clock.install({ time: new Date('2026-06-16T12:00:00') })
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  await createGoal(page, 'Exercise', 3, 'lift, swim')
  await navigateTo(page, 'Today')

  const today = (await page.locator('.goal-date-head.today').getAttribute('data-goal-date')) ?? todayISO()
  const unfinished = addDays(today, -1)
  const finished = addDays(today, -2)
  const unfinishedNested = addDays(today, -3)
  const historyStart = addDays(today, -6)
  await page.evaluate(({ today, unfinished, finished, unfinishedNested, historyStart }) => {
    const state = JSON.parse(localStorage.getItem('balance.appState.v1') || '{}')
    // Goal Rhythm's date row starts at the earliest goal start date.
    state.goals[0].activityPeriods = [{ startDate: historyStart, endDate: null }]
    const plan = (date: string, items: unknown[]) => ({
      id: `plan_${date}`,
      date,
      title: date,
      dailyReminder: '',
      generatedFromTemplateId: null,
      createdAt: `${date}T08:00:00.000Z`,
      items,
    })
    const item = (id: string, text: string, done: boolean, children: unknown[] = []) => ({
      id, text, html: text, done, startMinutes: null, endMinutes: null, children,
    })
    state.plans = [
      plan(unfinishedNested, [item('nested-parent', 'Parent', true, [item('nested-child', 'Child', false)])]),
      plan(finished, [item('done-a', 'Done A', true), item('done-b', 'Done B', true)]),
      plan(unfinished, [item('open-a', 'Open A', false), item('done-c', 'Done C', true)]),
      plan(today, [item('today-open', 'Today open', false)]),
    ]
    state.activePlanDate = today
    localStorage.setItem('balance.appState.v1', JSON.stringify(state))
  }, { today, unfinished, finished, unfinishedNested, historyStart })
  await page.reload()

  const head = (date: string) => page.locator(`.goal-date-head[data-goal-date="${date}"]`)
  await expect(head(unfinished)).toHaveClass(/incomplete/)
  await expect(head(unfinished).locator('.goal-date-incomplete-mark')).toBeVisible()
  await expect(head(unfinishedNested)).toHaveClass(/incomplete/)
  await expect(head(finished)).not.toHaveClass(/incomplete/)
  await expect(head(finished).locator('.goal-date-incomplete-mark')).toHaveCount(0)
  // Today is never marked, even with open tasks; days without a plan are not either.
  await expect(head(today)).not.toHaveClass(/incomplete/)
  await expect(head(addDays(today, -4))).not.toHaveClass(/incomplete/)

  // Checking the last open task clears the mark.
  await page.getByRole('textbox', { name: 'Day date', exact: true }).fill(unfinished)
  await page.getByRole('listitem', { name: 'Plan item: Open A' }).getByRole('checkbox').check()
  await expect(head(unfinished)).not.toHaveClass(/incomplete/)
})

test('Alt+K and the close button hide goal rhythm for 6 hours', async ({ page }) => {
  await page.clock.install()
  const goalRhythm = page.getByRole('region', { name: 'Goal history' })
  const goalSearch = page.getByRole('searchbox', { name: 'Search goals' })

  await expect(goalRhythm).toBeVisible()
  await goalSearch.evaluate((element) => {
    ;(window as typeof window & { goalSearchInputEvents?: number }).goalSearchInputEvents = 0
    element.addEventListener('input', () => {
      const testWindow = window as typeof window & { goalSearchInputEvents?: number }
      testWindow.goalSearchInputEvents = (testWindow.goalSearchInputEvents ?? 0) + 1
    })
  })
  await goalSearch.press('Alt+k')
  expect(
    await page.evaluate(
      () => (window as typeof window & { goalSearchInputEvents?: number }).goalSearchInputEvents,
    ),
  ).toBe(0)
  await expect(goalRhythm).toHaveCount(0)

  await page.clock.fastForward('05:59:00')
  expect(await goalRhythm.count()).toBe(0)
  await page.clock.fastForward('01:00')
  await expect(goalRhythm).toBeVisible()

  // The close button is the same hide, and it survives a reload.
  await goalRhythm.getByRole('button', { name: 'Hide goal rhythm for 6 hours' }).click()
  await expect(goalRhythm).toHaveCount(0)
  await page.reload()
  await expect(page.getByRole('region', { name: 'Daily plan' })).toBeVisible()
  expect(await goalRhythm.count()).toBe(0)
  await page.keyboard.press('Alt+k')
  await expect(goalRhythm).toBeVisible()

  const altLeftAllowed = await goalSearch.evaluate((element) =>
    element.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowLeft', code: 'ArrowLeft', altKey: true, bubbles: true, cancelable: true }),
    ),
  )
  const altRightAllowed = await goalSearch.evaluate((element) =>
    element.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowRight', code: 'ArrowRight', altKey: true, bubbles: true, cancelable: true }),
    ),
  )
  expect(altLeftAllowed).toBe(true)
  expect(altRightAllowed).toBe(true)

  await page.keyboard.press('Alt+k')
  await expect(goalRhythm).toHaveCount(0)
  await page.keyboard.press('Alt+k')
  await expect(goalRhythm).toBeVisible()
})

test('clicking a goal rhythm date opens that day in Today view', async ({ page }) => {
  const selectedDate = await page.locator('.date-input').inputValue()
  const targetDate = addDays(selectedDate, 2)

  await page.locator(`[data-goal-date="${targetDate}"]`).click()

  await expect(page.locator('.primary-nav > button.active')).toContainText('Today')
  await expect(page.locator('.date-input')).toHaveValue(targetDate)
})

test('a matching plan item previews its goal, then shows completion when checked', async ({ page }, testInfo) => {
  await generateDay(page)
  await createGoal(page, 'Exercise', 1, 'lift, swim')

  await openView(page, 'Today')
  const matchingText = await page.evaluate(() => {
    const state = JSON.parse(localStorage.getItem('balance.appState.v1') || '{}')
    return state.plans?.[0]?.items?.find((item: { text: string }) => /lift|swim/i.test(item.text))?.text ?? ''
  })
  expect(matchingText).not.toBe('')

  const row = page.getByRole('listitem', { name: `Plan item: ${matchingText}` })
  const goalBadge = row.locator('.plan-goal-badge', { hasText: 'Exercise' })
  await expect(goalBadge).toBeVisible()
  await expect(goalBadge.locator('span')).toHaveCount(0)

  await row.getByRole('checkbox', { name: 'Complete item' }).check()

  await expect(goalBadge.locator('span')).toHaveText('✓')
  await expect
    .poll(async () =>
      page.evaluate(() => {
        const state = JSON.parse(localStorage.getItem('balance.appState.v1') || '{}')
        return state.goalCompletions?.map((completion: { goalId: string; itemIds: string[] }) => ({
          goalId: completion.goalId,
          itemIds: completion.itemIds,
        }))
      }),
    )
    .toHaveLength(1)

  await page.screenshot({
    path: `artifacts/visual-smoke/${testInfo.project.name}-goal-completed.png`,
    fullPage: true,
  })

  await openView(page, 'Goals')
  await page.getByLabel('Matching terms for Exercise').fill('rowing')
  await page.getByLabel('Matching terms for Exercise').press('Tab')
  await openView(page, 'Today')
  await expect(row.locator('.plan-goal-badge', { hasText: 'Exercise' })).toHaveCount(0)
  await expect
    .poll(async () =>
      page.evaluate(() => {
        const state = JSON.parse(localStorage.getItem('balance.appState.v1') || '{}')
        return state.goalCompletions?.length ?? -1
      }),
    )
    .toBe(0)

  const editor = row.locator('[contenteditable="true"]')
  const editorId = await editor.getAttribute('data-plan-text-input-id')
  expect(editorId).not.toBeNull()
  await editor.evaluate((element) => {
    element.textContent = 'rowing'
    element.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: 'rowing' }))
    element.textContent = 'rowing workout'
    element.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: ' workout' }))
  })
  await expect
    .poll(async () =>
      page.evaluate(() => {
        const state = JSON.parse(localStorage.getItem('balance.appState.v1') || '{}')
        const payload = state.operations?.at(-1)?.payload
        return payload?.entityChanges?.upserts?.filter(
          (upsert: { collection: string }) => upsert.collection === 'goalCompletions',
        ).length ?? -1
      }),
    )
    .toBe(1)
  await page.locator(`[data-plan-text-input-id="${editorId}"]`).fill(matchingText)

  await openView(page, 'Goals')
  await page.getByLabel('Matching terms for Exercise').fill('lift, swim')
  await page.getByLabel('Matching terms for Exercise').press('Tab')
  await openView(page, 'Today')
  await expect(row.locator('.plan-goal-badge', { hasText: 'Exercise' })).toBeVisible()

  await row.getByRole('checkbox', { name: 'Complete item' }).uncheck()
  await expect(goalBadge).toBeVisible()
  await expect(goalBadge.locator('span')).toHaveCount(0)
  await expect
    .poll(async () =>
      page.evaluate(() => {
        const state = JSON.parse(localStorage.getItem('balance.appState.v1') || '{}')
        return state.goalCompletions?.length ?? -1
      }),
    )
    .toBe(0)
})

test('the goal burst always clears its canvas, even after a frame fails', async ({ page }) => {
  await generateDay(page)
  await createGoal(page, 'Exercise', 1, 'lift, swim')

  await openView(page, 'Today')
  const matchingText = await page.evaluate(() => {
    const state = JSON.parse(localStorage.getItem('balance.appState.v1') || '{}')
    return state.plans?.[0]?.items?.find((item: { text: string }) => /lift|swim/i.test(item.text))?.text ?? ''
  })
  expect(matchingText).not.toBe('')

  const canvas = page.locator('.goal-burst-canvas')
  const canvasPixels = () => canvas.evaluate((element: HTMLCanvasElement) => element.width * element.height)
  const checkbox = page.getByRole('listitem', { name: `Plan item: ${matchingText}` }).getByRole('checkbox', { name: 'Complete item' })
  await expect.poll(canvasPixels).toBe(0)

  // A frame that throws must not leave its last paint stuck over the UI.
  await page.evaluate(() => {
    const original = CanvasRenderingContext2D.prototype.createRadialGradient
    CanvasRenderingContext2D.prototype.createRadialGradient = function () {
      CanvasRenderingContext2D.prototype.createRadialGradient = original
      throw new Error('synthetic frame failure')
    }
  })
  await checkbox.check()
  await expect.poll(canvasPixels).toBe(0)

  // Later bursts still play, then release the canvas on their own.
  await checkbox.uncheck()
  await checkbox.check()
  await expect.poll(canvasPixels).toBeGreaterThan(0)
  await expect.poll(canvasPixels, { timeout: 6000 }).toBe(0)
})

test('a not-yet-due goal previews when its single-word term matches at a word boundary', async ({ page }) => {
  await generateDay(page)
  await createGoal(page, 'DJ practice', 7, 'dj')
  await openView(page, 'Today')

  const row = page.locator('[data-plan-item-id]').first()
  const editor = row.locator('[contenteditable="true"]')
  await editor.fill('adjust the playlist')
  await expect(row.locator('.plan-goal-badge')).toHaveCount(0)

  await editor.fill('Practice (DJ), then rest')
  const goalBadge = row.getByRole('button', { name: 'DJ practice — show in goal rhythm' })
  await expect(goalBadge).toBeVisible()
  await expect(goalBadge.locator('span')).toHaveCount(0)

  await row.getByRole('checkbox', { name: 'Complete item' }).check()
  await expect(row.locator('.plan-goal-badge', { hasText: 'DJ practice' })).toBeVisible()
  await expect
    .poll(() =>
      page.evaluate(() => {
        const state = JSON.parse(localStorage.getItem('balance.appState.v1') || '{}')
        return state.goalCompletions?.[0]?.matchedTerms ?? []
      }),
    )
    .toEqual(['dj'])
})

test('direct edits to an older plan item can complete an overdue goal', async ({ page }) => {
  const oldDate = addDays(todayISO(), -3)
  const timestamp = new Date().toISOString()

  await page.evaluate(
    ({ oldDate, timestamp }) => {
      const state = JSON.parse(localStorage.getItem('balance.appState.v1') || '{}')
      state.activePlanDate = oldDate
      state.plans = [
        {
          id: 'plan_old',
          date: oldDate,
          title: 'Old saved day',
          dailyReminder: '',
          generatedFromTemplateId: null,
          createdAt: timestamp,
          items: [
            {
              id: 'item_old',
              text: 'ordinary task',
              html: 'ordinary task',
              done: false,
              startMinutes: null,
              endMinutes: null,
              children: [],
            },
          ],
        },
      ]
      state.goals = [
        {
          id: 'goal_read',
          name: 'Read',
          cadenceDays: 4,
          matchTerms: ['read'],
          hue: 200,
          activityPeriods: [{ startDate: addDaysInBrowser(oldDate, -4), endDate: null }],
          createdAt: timestamp,
          updatedAt: timestamp,
        },
      ]
      state.goalCompletions = []
      localStorage.setItem('balance.appState.v1', JSON.stringify(state))

      function addDaysInBrowser(date: string, days: number) {
        const parsed = new Date(`${date}T12:00:00`)
        parsed.setDate(parsed.getDate() + days)
        const year = parsed.getFullYear()
        const month = String(parsed.getMonth() + 1).padStart(2, '0')
        const day = String(parsed.getDate()).padStart(2, '0')
        return `${year}-${month}-${day}`
      }
    },
    { oldDate, timestamp },
  )
  await page.reload()

  const row = page.locator('[data-plan-item-id="item_old"]')
  await row.locator('[contenteditable="true"]').fill('read a chapter')
  await row.getByRole('checkbox', { name: 'Complete item' }).check()

  await expect(row.locator('.plan-goal-badge', { hasText: 'Read' })).toBeVisible()
  await expect
    .poll(async () =>
      page.evaluate(() => {
        const state = JSON.parse(localStorage.getItem('balance.appState.v1') || '{}')
        return state.goalCompletions?.map((completion: { goalId: string; date: string; itemIds: string[] }) => ({
          goalId: completion.goalId,
          date: completion.date,
          itemIds: completion.itemIds,
        }))
      }),
    )
    .toEqual([{ goalId: 'goal_read', date: oldDate, itemIds: ['item_old'] }])
})

test('task typing only rescans goals when its match result changes', async ({ page }) => {
  const matchTerm = 'needle-goal-token'
  await generateDay(page)
  await createGoal(page, 'Needle', 1, matchTerm)
  await openView(page, 'Today')

  const wakeRow = page.getByRole('listitem', { name: 'Plan item: Wake up' })
  const targetRow = page.getByRole('listitem', { name: 'Plan item: Work block' })
  const targetId = await targetRow.getAttribute('data-plan-item-id')
  expect(targetId).not.toBeNull()
  const stableTargetRow = page.locator(`[data-plan-item-id="${targetId}"]`)
  const targetEditor = stableTargetRow.locator('[contenteditable="true"]')
  await wakeRow.getByRole('checkbox', { name: 'Complete item' }).check()

  await page.evaluate((term) => {
    const originalIndexOf = String.prototype.indexOf
    ;(window as Window & { unrelatedGoalScans?: number }).unrelatedGoalScans = 0
    String.prototype.indexOf = function (searchString: string, position?: number) {
      if (String(this).toLocaleLowerCase() === 'wake up' && searchString === term) {
        ;(window as Window & { unrelatedGoalScans?: number }).unrelatedGoalScans! += 1
      }
      return originalIndexOf.call(this, searchString, position)
    }
  }, matchTerm)

  await targetEditor.fill('prefix ')
  await targetEditor.pressSequentially('ordinary typing')
  await expect.poll(() => unrelatedGoalScans(page)).toBe(0)

  await stableTargetRow.getByRole('checkbox', { name: 'Complete item' }).check()
  await page.evaluate(() => {
    ;(window as Window & { unrelatedGoalScans?: number }).unrelatedGoalScans = 0
  })

  await targetEditor.pressSequentially(matchTerm)
  await expect(stableTargetRow.locator('.plan-goal-badge', { hasText: 'Needle' })).toBeVisible()
  await expect.poll(() => unrelatedGoalScans(page)).toBe(1)

  await targetEditor.pressSequentially(' suffix')
  await expect.poll(() => unrelatedGoalScans(page)).toBe(1)
})

test('old goal snapshots survive rule edits and archived goals leave rhythm', async ({ page }, testInfo) => {
  await generateDay(page)
  await createGoal(page, 'Exercise', 3, 'lift, swim')
  await openView(page, 'Today')

  const matchingText = await page.evaluate(() => {
    const state = JSON.parse(localStorage.getItem('balance.appState.v1') || '{}')
    return state.plans?.[0]?.items?.find((item: { text: string }) => /lift|swim/i.test(item.text))?.text ?? ''
  })
  await page.getByRole('listitem', { name: `Plan item: ${matchingText}` }).getByRole('checkbox', { name: 'Complete item' }).check()

  const oldDate = addDays(todayISO(), -5)
  await page.evaluate((date) => {
    const state = JSON.parse(localStorage.getItem('balance.appState.v1') || '{}')
    state.plans[0].date = date
    state.plans[0].title = 'Old saved day'
    state.activePlanDate = date
    state.goals.find((goal: { name: string }) => goal.name === 'Exercise').activityPeriods = [{ startDate: date, endDate: null }]
    state.goalCompletions[0].date = date
    localStorage.setItem('balance.appState.v1', JSON.stringify(state))
  }, oldDate)
  await page.reload()

  await openView(page, 'Goals')
  const termsInput = page.getByLabel('Matching terms for Exercise')
  await termsInput.fill('rowing')
  await termsInput.press('Tab')
  await expect
    .poll(async () =>
      page.evaluate((date) => {
        const state = JSON.parse(localStorage.getItem('balance.appState.v1') || '{}')
        return state.goalCompletions?.some((completion: { date: string }) => completion.date === date)
      }, oldDate),
    )
    .toBe(true)

  await expect(page.getByRole('button', { name: 'Delete', exact: true })).toHaveCount(0)
  await goalCard(page, 'Exercise').getByRole('button', { name: 'Archive', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Archive', exact: true })).toBeVisible()
  await expect(goalCard(page, 'Exercise').getByText('Archived', { exact: true })).toBeVisible()
  // The hidden cached grid applies changed goals when Today becomes active.
  await openView(page, 'Today')
  await expect(page.locator('.goal-history-name', { hasText: 'Exercise' })).toHaveCount(0)
  await expect(page.locator(`.goal-day-cell[title="Exercise · ${oldDate} · completed"]`)).toHaveCount(0)
  await openView(page, 'Goals')

  const dialogMessages: string[] = []
  page.on('dialog', async (dialog) => {
    dialogMessages.push(dialog.message())
    await dialog.dismiss()
  })
  await page.getByRole('button', { name: 'Delete', exact: true }).click()
  await expect.poll(() => dialogMessages.length).toBe(1)
  expect(dialogMessages[0]).toContain('Permanently delete “Exercise” and its 1 saved completion?')
  await expect(page.getByLabel('Goal name: Exercise')).toBeVisible()

  await page.screenshot({
    path: `artifacts/visual-smoke/${testInfo.project.name}-goals-archived-history.png`,
    fullPage: true,
  })
})

test('a completion resets a rolling deadline and late days stay overdue', async ({ page }, testInfo) => {
  const historyStart = addDays(todayISO(), -120)
  const firstCompletion = addDays(todayISO(), -7)
  const coverageEnd = addDays(firstCompletion, 3)
  const dueDate = addDays(firstCompletion, 4)
  const firstOverdueDate = addDays(firstCompletion, 5)
  const lastOverdueDate = addDays(firstCompletion, 6)
  const secondCompletion = addDays(firstCompletion, 7)

  await page.evaluate(
    ({ historyStart, firstCompletion, secondCompletion }) => {
      const state = JSON.parse(localStorage.getItem('balance.appState.v1') || '{}')
      state.goals = [
        {
          id: 'goal_beats',
          name: 'Make a beat',
          cadenceDays: 4,
          matchTerms: ['beat'],
          hue: 278,
          activityPeriods: [{ startDate: historyStart, endDate: null }],
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        },
      ]
      state.goalCompletions = [
        {
          goalId: 'goal_beats',
          date: firstCompletion,
          itemIds: ['item_first'],
          matchedTerms: ['beat'],
          computedAt: new Date().toISOString(),
        },
        {
          goalId: 'goal_beats',
          date: secondCompletion,
          itemIds: ['item_second'],
          matchedTerms: ['beat'],
          computedAt: new Date().toISOString(),
        },
      ]
      localStorage.setItem('balance.appState.v1', JSON.stringify(state))
    },
    { historyStart, firstCompletion, secondCompletion },
  )
  await page.reload()

  await expect(page.getByLabel('Days of goal history')).toHaveCount(0)
  await expect(page.locator('.goal-date-head').first()).toHaveAttribute('data-goal-date', historyStart)
  await expect(page.locator('.goal-date-head.today')).toHaveAttribute('data-goal-date', todayISO())

  await expect(page.locator(`.goal-day-cell[title="Make a beat · ${firstCompletion} · completed"]`)).toHaveClass(/segment-start/)
  await expect(page.locator(`.goal-day-cell[title="Make a beat · ${coverageEnd} · active"]`)).toHaveClass(/segment-end/)
  const missedDeadline = page.locator(`.goal-day-cell[title="Make a beat · ${dueDate} · overdue"]`)
  await expect(missedDeadline).toHaveClass(/segment-start/)
  await expect(missedDeadline.locator('.overdue-mark svg')).toBeVisible()
  await expect(page.locator(`.goal-day-cell[title="Make a beat · ${firstOverdueDate} · overdue"] .overdue-mark svg`)).toBeVisible()
  await expect(page.locator(`.goal-day-cell[title="Make a beat · ${lastOverdueDate} · overdue"]`)).toHaveClass(/segment-end/)
  await expect(page.locator(`.goal-day-cell[title="Make a beat · ${secondCompletion} · completed"]`)).toHaveClass(/segment-start/)
  await expect(page.locator('.goal-history-name', { hasText: 'Make a beat' }).locator('.goal-lapse')).toHaveText('4d left')

  await page.screenshot({
    path: `artifacts/visual-smoke/${testInfo.project.name}-goal-cadence-segments.png`,
    fullPage: true,
  })
})

for (const { cadenceDays, completionOffset, nextStartOffset } of [
  { cadenceDays: 3, completionOffset: -3, nextStartOffset: 0 },
  { cadenceDays: 2, completionOffset: -1, nextStartOffset: 1 },
]) {
  test(`Goal Rhythm renders capped ${cadenceDays}-day future pills`, async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 'desktop', 'Goal Rhythm is desktop-only')
    const today = todayISO()
    const completedDate = addDays(today, completionOffset)
    await page.evaluate(({ cadenceDays, completedDate }) => {
      const state = JSON.parse(localStorage.getItem('balance.appState.v1') || '{}')
      const timestamp = new Date().toISOString()
      state.goals = [{
        id: 'goal_read', name: 'Read', cadenceDays, matchTerms: ['read'], hue: 200,
        activityPeriods: [{ startDate: completedDate, endDate: null }],
        createdAt: timestamp, updatedAt: timestamp,
      }]
      state.goalCompletions = [{
        goalId: 'goal_read', date: completedDate, itemIds: ['item_read'],
        matchedTerms: ['read'], computedAt: timestamp,
      }]
      localStorage.setItem('balance.appState.v1', JSON.stringify(state))
    }, { cadenceDays, completedDate })
    await page.reload()

    const cellOn = (date: string) => page.locator(`.goal-day-cell[title^="Read · ${date} ·"]`)
    await expect(cellOn(completedDate)).toHaveClass(/completed/)
    await expect(cellOn(addDays(completedDate, cadenceDays - 1))).toHaveClass(/segment-end/)
    for (let offset = nextStartOffset; offset <= 6; offset += cadenceDays) {
      const endOffset = Math.min(offset + cadenceDays - 1, 6)
      const start = cellOn(addDays(today, offset))
      const end = cellOn(addDays(today, endOffset))
      await expect(start).toHaveClass(/segment-start/)
      await expect(start).toHaveCSS('border-top-left-radius', '15px')
      await expect(end).toHaveClass(/segment-end/)
      await expect(end).toHaveCSS('border-top-right-radius', '15px')
      if (offset !== endOffset) {
        await expect(start).not.toHaveClass(/segment-end/)
        await expect(end).not.toHaveClass(/segment-start/)
      }
    }
    await expect(page.locator('.goal-day-cell.future .checked, .goal-day-cell.future .overdue-mark')).toHaveCount(0)
    await page.screenshot({
      path: `artifacts/visual-smoke/${testInfo.project.name}-goal-future-pills-${cadenceDays}d.png`,
      fullPage: true,
    })
  })
}

test('editing cadence preserves the old Goal Rhythm schedule after reload', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop', 'Goal Rhythm is desktop-only')
  const today = await page.evaluate(() => {
    const state = JSON.parse(localStorage.getItem('balance.appState.v1') || '{}')
    return state.activePlanDate as string
  })
  const historyStart = addDays(today, -2)
  const completionDate = addDays(today, -1)
  const tomorrow = addDays(today, 1)

  await page.evaluate(
    ({ historyStart, completionDate }) => {
      const state = JSON.parse(localStorage.getItem('balance.appState.v1') || '{}')
      const timestamp = new Date().toISOString()
      state.goals = [
        {
          id: 'goal_read',
          name: 'Read',
          nameHtml: 'Read',
          cadenceDays: 1,
          matchTerms: ['read'],
          matchTermsHtml: 'read',
          hue: 200,
          lightness: 50,
          activityPeriods: [{ startDate: historyStart, endDate: null }],
          createdAt: timestamp,
          updatedAt: timestamp,
        },
      ]
      state.goalCompletions = [
        {
          goalId: 'goal_read',
          date: completionDate,
          itemIds: ['item_read'],
          matchedTerms: ['read'],
          computedAt: timestamp,
        },
      ]
      localStorage.setItem('balance.appState.v1', JSON.stringify(state))
    },
    { historyStart, completionDate },
  )
  await page.reload()

  await openGoalsFromRhythm(page)
  await page.getByLabel('Cadence days for Read').fill('2')
  await page.getByLabel('Cadence days for Read').press('Tab')
  await expect.poll(() => page.evaluate(() => {
    const state = JSON.parse(localStorage.getItem('balance.appState.v1') || '{}')
    return state.goals?.[0]?.cadenceHistory
  })).toEqual([
    { startDate: historyStart, cadenceDays: 1 },
    { startDate: today, cadenceDays: 2 },
  ])

  await page.reload()
  await expect(page.locator(`.goal-day-cell[title="Read · ${completionDate} · completed"]`)).toHaveClass(/segment-end/)
  await expect(page.locator(`.goal-day-cell[title="Read · ${today} · active"]`)).toHaveClass(/segment-start/)
  await expect(page.locator(`.goal-day-cell[title="Read · ${today} · active"]`)).toHaveClass(/relieved/)
  await expect(page.locator(`.goal-day-cell[title="Read · ${tomorrow} · active"]`)).toHaveClass(/segment-start/)
  await expect(page.locator(`.goal-day-cell[title="Read · ${addDays(today, 2)} · active"]`)).toHaveClass(/segment-end/)
})

test('cadence edits retain recent completion coverage in both history views after reload', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop', 'Goal Rhythm is desktop-only')
  const today = todayISO()
  const completionDate = addDays(today, -4)
  const priorChange = addDays(today, -3)
  const start = addDays(today, -20)
  await page.evaluate(({ today, completionDate, priorChange, start }) => {
    const state = JSON.parse(localStorage.getItem('balance.appState.v1') || '{}')
    const timestamp = new Date().toISOString()
    state.goals = [{
      id: 'goal_read', name: 'Read', nameHtml: 'Read', cadenceDays: 10,
      matchTerms: ['read'], matchTermsHtml: 'read', hue: 200, lightness: 50,
      activityPeriods: [{ startDate: start, endDate: null }],
      cadenceHistory: [{ startDate: start, cadenceDays: 7 }, { startDate: priorChange, cadenceDays: 10 }],
      createdAt: timestamp, updatedAt: timestamp,
    }]
    state.goalCompletions = [{ goalId: 'goal_read', date: completionDate, itemIds: ['synthetic_read'], matchedTerms: ['read'], computedAt: timestamp }]
    state.activePlanDate = today
    localStorage.setItem('balance.appState.v1', JSON.stringify(state))
  }, { today, completionDate, priorChange, start })
  await page.reload()
  await openGoalsFromRhythm(page)
  await page.getByLabel('Cadence days for Read').fill('8')
  await page.getByLabel('Cadence days for Read').press('Tab')
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('balance.appState.v1') || '{}').goals[0].cadenceDays)).toBe(8)
  await page.reload()
  for (let offset = -3; offset <= 0; offset += 1) {
    const date = addDays(today, offset)
    const cell = page.locator(`.goal-day-cell[title="Read · ${date} · active"]`)
    await expect(cell).toHaveClass(/relieved/)
    await expect(cell.locator('.open, .overdue-mark')).toHaveCount(0)
  }
  await openGoalsFromRhythm(page)
  for (let offset = -3; offset <= 0; offset += 1) {
    const cell = page.locator(`.goal-recent-day[data-goal-date="${addDays(today, offset)}"]`)
    await expect(cell).not.toHaveClass(/missed|overdue/)
    await expect(cell).toHaveClass(/relieved/)
    await expect(cell.locator('.goal-cell-mark.relieved-mark svg')).toBeVisible()
    await expect(cell).toHaveAttribute('aria-label', /covered by completion/)
  }
})

test('an unmet rolling deadline stays open until completing today resets its cadence', async ({ page }, testInfo) => {
  const start = addDays(todayISO(), -7)
  const deadline = addDays(start, 2)
  const secondStart = addDays(start, 3)
  const lateCompletion = todayISO()

  await page.evaluate((start) => {
    const state = JSON.parse(localStorage.getItem('balance.appState.v1') || '{}')
    const timestamp = new Date().toISOString()
    state.goals = [
      {
        id: 'goal_read',
        name: 'Read',
        cadenceDays: 3,
        matchTerms: ['read'],
        hue: 200,
        activityPeriods: [{ startDate: start, endDate: null }],
        createdAt: timestamp,
        updatedAt: timestamp,
      },
    ]
    state.goalCompletions = []
    localStorage.setItem('balance.appState.v1', JSON.stringify(state))
  }, start)
  await page.reload()

  const lapsePill = page.locator('.goal-history-name', { hasText: 'Read' }).locator('.goal-lapse')
  await expect(lapsePill).toHaveText('5d over')
  await expect(lapsePill).toHaveClass(/overdue/)
  await expect(page.locator('.goal-history-summary')).toHaveText('1 overdue, 0 upcoming in the next 3 days')

  await expect(page.locator(`.goal-day-cell[title="Read · ${start} · missed"]`)).toHaveClass(/segment-start/)
  await expect(page.locator(`.goal-day-cell[title="Read · ${deadline} · overdue"] .overdue-mark svg`)).toBeVisible()
  await expect(page.locator(`.goal-day-cell[title="Read · ${secondStart} · overdue"] .overdue-mark svg`)).toBeVisible()
  const actionableToday = page.locator(`.goal-day-cell[title="Read · ${todayISO()} · active"]`)
  await expect(actionableToday).not.toHaveClass(/segment-end/)
  await expect(actionableToday.locator('.goal-cell-mark.open')).toBeVisible()

  await expect(page.locator('.goal-date-head.future')).toHaveCount(6)
  await expect(page.locator('.goal-day-cell.segment-end')).toHaveCount(0)
  await expect(page.locator('.goal-day-cell.future.segment-start')).toHaveCount(0)
  await expect(page.locator('.goal-day-cell.future .overdue-mark')).toHaveCount(0)
  await expect(page.locator('.goal-day-cell').last()).toHaveCSS('border-top-right-radius', '0px')
  await expect(page.locator('.goal-day-cell').last()).toHaveCSS('border-right-width', '0px')
  await page.locator('.goal-history-panel').screenshot({ path: `artifacts/visual-smoke/${testInfo.project.name}-overdue-open-pill.png` })

  await page.evaluate((lateCompletion) => {
    const state = JSON.parse(localStorage.getItem('balance.appState.v1') || '{}')
    state.goalCompletions = [
      {
        goalId: 'goal_read',
        date: lateCompletion,
        itemIds: ['item_read'],
        matchedTerms: ['read'],
        computedAt: new Date().toISOString(),
      },
    ]
    localStorage.setItem('balance.appState.v1', JSON.stringify(state))
  }, lateCompletion)
  await page.reload()

  await expect(lapsePill).toHaveText('3d left')
  await expect(page.locator(`.goal-day-cell[title="Read · ${deadline} · overdue"]`)).toBeVisible()
  await expect(page.locator(`.goal-day-cell[title="Read · ${secondStart} · overdue"]`)).toBeVisible()
  await expect(page.locator(`.goal-day-cell[title="Read · ${addDays(lateCompletion, -1)} · overdue"]`)).toHaveClass(/segment-end/)
  await expect(page.locator(`.goal-day-cell[title="Read · ${lateCompletion} · completed"]`)).toHaveClass(/segment-start/)
  await expect(page.locator(`.goal-day-cell[title="Read · ${addDays(lateCompletion, 2)} · active"]`)).toHaveClass(/segment-end/)
  await expect(page.locator(`.goal-day-cell[title="Read · ${addDays(lateCompletion, 3)} · active"]`)).toHaveClass(/segment-start/)
  await page.locator('.goal-history-panel').screenshot({ path: `artifacts/visual-smoke/${testInfo.project.name}-overdue-completed-today.png` })
})

test('goal rhythm keeps one open overdue segment when saved activity periods overlap', async ({ page }) => {
  const firstStart = addDays(todayISO(), -8)
  const overlapStart = addDays(todayISO(), -5)
  const firstEnd = addDays(todayISO(), -2)

  await page.evaluate(
    ({ firstStart, overlapStart, firstEnd }) => {
      const state = JSON.parse(localStorage.getItem('balance.appState.v1') || '{}')
      const timestamp = new Date().toISOString()
      state.goals = [
        {
          id: 'goal_overlap',
          name: 'Overlapping history',
          cadenceDays: 3,
          matchTerms: ['overlap'],
          hue: 160,
          activityPeriods: [
            { startDate: firstStart, endDate: firstEnd },
            { startDate: overlapStart, endDate: null },
          ],
          createdAt: timestamp,
          updatedAt: timestamp,
        },
      ]
      state.goalCompletions = []
      localStorage.setItem('balance.appState.v1', JSON.stringify(state))
    },
    { firstStart, overlapStart, firstEnd },
  )
  await page.reload()

  const overlapBoundary = page.locator(`.goal-day-cell[title="Overlapping history · ${overlapStart} · overdue"]`)
  await expect(overlapBoundary).not.toHaveClass(/segment-start/)

  const currentDay = page.locator(`.goal-day-cell[title="Overlapping history · ${todayISO()} · active"]`)
  await expect(currentDay).not.toHaveClass(/segment-end/)
  await expect(page.locator('.goal-day-cell.segment-start')).toHaveCount(1)
  await expect(page.locator('.goal-day-cell.segment-end')).toHaveCount(0)
  await expect(page.locator('.goal-day-cell').last()).toHaveCSS('border-bottom-right-radius', '0px')
})

test('goal rhythm and the goals page both use urgency order', async ({ page }, testInfo) => {
  const today = todayISO()
  const fiveDaysAgo = addDays(today, -5)
  const threeDaysAgo = addDays(today, -3)
  const yesterday = addDays(today, -1)

  await page.evaluate(
    ({ today, fiveDaysAgo, threeDaysAgo, yesterday }) => {
      const state = JSON.parse(localStorage.getItem('balance.appState.v1') || '{}')
      const timestamp = new Date().toISOString()
      state.goals = [
        {
          id: 'goal_long_tie',
          name: 'Long tie',
          cadenceDays: 7,
          matchTerms: ['long'],
          hue: 120,
          activityPeriods: [{ startDate: threeDaysAgo, endDate: null }],
          createdAt: timestamp,
          updatedAt: timestamp,
        },
        {
          id: 'goal_short_tie',
          name: 'Short tie',
          cadenceDays: 4,
          matchTerms: ['short'],
          hue: 80,
          activityPeriods: [{ startDate: today, endDate: null }],
          createdAt: timestamp,
          updatedAt: timestamp,
        },
        {
          id: 'goal_sooner',
          name: 'Sooner',
          cadenceDays: 2,
          matchTerms: ['soon'],
          hue: 0,
          activityPeriods: [{ startDate: yesterday, endDate: null }],
          createdAt: timestamp,
          updatedAt: timestamp,
        },
        {
          id: 'goal_overdue',
          name: 'Overdue',
          cadenceDays: 3,
          matchTerms: ['overdue'],
          hue: 220,
          activityPeriods: [{ startDate: fiveDaysAgo, endDate: null }],
          createdAt: timestamp,
          updatedAt: timestamp,
        },
        {
          id: 'goal_archived_daily',
          name: 'Archived daily',
          cadenceDays: 1,
          matchTerms: ['daily'],
          hue: 40,
          activityPeriods: [{ startDate: yesterday, endDate: yesterday }],
          createdAt: timestamp,
          updatedAt: timestamp,
        },
      ]
      state.goalCompletions = []
      localStorage.setItem('balance.appState.v1', JSON.stringify(state))
    },
    { today, fiveDaysAgo, threeDaysAgo, yesterday },
  )
  await page.reload()

  await expect(page.locator('.goal-history-name span:not(.goal-color-dot)').allTextContents()).resolves.toEqual([
    'Overdue',
    'Sooner',
    'Short tie',
    'Long tie',
  ])

  const goalRhythm = page.getByRole('region', { name: 'Goal history' })
  const goalsButton = goalRhythm.getByRole('button', { name: 'Goals', exact: true })
  const goalSearch = page.getByRole('searchbox', { name: 'Search goals' })
  const [goalsBounds, searchBounds] = await Promise.all([goalsButton.boundingBox(), goalSearch.boundingBox()])
  expect(goalsBounds).not.toBeNull()
  expect(searchBounds).not.toBeNull()
  expect(goalsBounds!.x + goalsBounds!.width).toBeLessThan(searchBounds!.x)

  if (testInfo.project.name === 'desktop') {
    const summaryBounds = await page.locator('.goal-history-summary').boundingBox()
    expect(summaryBounds).not.toBeNull()
    expect(searchBounds!.x + searchBounds!.width).toBeLessThan(summaryBounds!.x)
  }

  await goalSearch.fill('Sooner')
  await expect(page.locator('.goal-history-name span:not(.goal-color-dot)').allTextContents()).resolves.toEqual(['Sooner'])
  await goalSearch.fill('')

  await goalsButton.click()
  await expect(
    page.locator('.goal-card .goal-name-input').evaluateAll((inputs) =>
      inputs.map((input) => input.textContent),
    ),
  ).resolves.toEqual(['Overdue', 'Sooner', 'Short tie', 'Long tie', 'Archived daily'])
  await expect(page.getByRole('heading', { name: 'Archive', exact: true })).toBeVisible()
})

test('goal rhythm separately counts overdue and upcoming goals for the viewed day', async ({ page }) => {
  const today = await page.locator('.date-input').inputValue()
  const yesterday = addDays(today, -1)

  await page.evaluate(({ today, yesterday }) => {
    const state = JSON.parse(localStorage.getItem('balance.appState.v1') || '{}')
    const timestamp = new Date().toISOString()
    state.goals = [
      {
        id: 'goal_daily',
        name: 'Daily goal',
        cadenceDays: 1,
        matchTerms: ['daily'],
        hue: 0,
        activityPeriods: [{ startDate: yesterday, endDate: null }],
        createdAt: timestamp,
        updatedAt: timestamp,
      },
      {
        id: 'goal_today',
        name: 'Due today',
        cadenceDays: 1,
        matchTerms: ['today'],
        hue: 40,
        activityPeriods: [{ startDate: today, endDate: null }],
        createdAt: timestamp,
        updatedAt: timestamp,
      },
      {
        id: 'goal_three_days',
        name: 'Due in three days',
        cadenceDays: 4,
        matchTerms: ['soon'],
        hue: 80,
        activityPeriods: [{ startDate: today, endDate: null }],
        createdAt: timestamp,
        updatedAt: timestamp,
      },
      {
        id: 'goal_four_days',
        name: 'Due in four days',
        cadenceDays: 5,
        matchTerms: ['later'],
        hue: 120,
        activityPeriods: [{ startDate: today, endDate: null }],
        createdAt: timestamp,
        updatedAt: timestamp,
      },
    ]
    state.goalCompletions = []
    localStorage.setItem('balance.appState.v1', JSON.stringify(state))
  }, { today, yesterday })
  await page.reload()

  const goalSummary = page.locator('.goal-history-summary')
  await expect(goalSummary).toHaveText('1 overdue, 2 upcoming in the next 3 days')

  await page.getByRole('button', { name: `Open ${yesterday} in Today view` }).click()

  await expect(goalSummary).toHaveText('0 overdue, 1 upcoming in the next 3 days')
})

test('n goals template items use goal names instead of matching terms', async ({ page }) => {
  const today = todayISO()

  await page.evaluate((today) => {
    const state = JSON.parse(localStorage.getItem('balance.appState.v1') || '{}')
    const timestamp = new Date().toISOString()
    state.templates[0].items = [
      {
        id: 'template_item_goals',
        startMinutes: null,
        endMinutes: null,
        options: [{ id: 'option_goals', text: '1 goals', html: '1 goals', probability: 100 }],
        children: [],
      },
    ]
    state.goals = [
      {
        id: 'goal_music',
        name: 'Write music',
        cadenceDays: 3,
        matchTerms: ['beat'],
        hue: 278,
        activityPeriods: [{ startDate: today, endDate: null }],
        createdAt: timestamp,
        updatedAt: timestamp,
      },
    ]
    localStorage.setItem('balance.appState.v1', JSON.stringify(state))
  }, today)
  await page.reload()

  await generateDay(page)

  await expect(page.getByRole('listitem', { name: 'Plan item: Write music' })).toBeVisible()
  await expect(page.getByRole('listitem', { name: 'Plan item: beat' })).toHaveCount(0)
})

const selectedDay = '2026-08-31'
test(`day generation opens the goal doability review for legacy overdue and repeatedly missed goals on ${selectedDay}`, async ({ page }, testInfo) => {
  await page.clock.install({ time: new Date('2026-08-31T12:00:00') })
  await page.evaluate(() => localStorage.clear())
  await page.reload()

  await page.evaluate((selectedDay) => {
    const state = JSON.parse(localStorage.getItem('balance.appState.v1') || '{}')
    const timestamp = '2026-08-01T12:00:00.000Z'
    const baseGoal = {
      nameHtml: '',
      cadenceDays: 1,
      matchTerms: ['goal'],
      matchTermsHtml: 'goal',
      hue: 165,
      lightness: 50,
      activityPeriods: [{ startDate: '2026-08-26', endDate: null }],
      createdAt: timestamp,
      updatedAt: timestamp,
    }
    const extraGoals = Array.from({ length: 12 }, (_, index) => ({
      ...baseGoal,
      id: `goal_extra_${index}`,
      name: `Review goal ${index + 1}`,
      nameHtml: `Review goal ${index + 1}`,
    }))
    state.goals = [
      {
        ...baseGoal,
        id: 'goal_legacy',
        name: 'Call someone',
        nameHtml: 'Call someone',
        presentationTrackingStartedAt: '2026-08-29T08:00:00.000Z',
      },
      {
        ...baseGoal,
        id: 'goal_tracked',
        name: 'Draw briefly',
        nameHtml: 'Draw briefly',
        presentationTrackingStartedAt: timestamp,
      },
      ...extraGoals,
    ]
    state.goalCompletions = []
    state.plans = ['2026-08-26', '2026-08-27', '2026-08-28', '2026-08-29'].map((date) => ({
      id: `plan_${date}`,
      date,
      title: date,
      dailyReminder: '',
      generatedFromTemplateId: state.templates[0].id,
      generatedGoalIds: ['goal_tracked'],
      createdAt: `${date}T08:00:00.000Z`,
      items: [],
    }))
    state.activePlanDate = selectedDay
    localStorage.setItem('balance.appState.v1', JSON.stringify(state))
  }, selectedDay)
  await page.reload()

  if (testInfo.project.name === 'mobile') {
    const emptyState = page.locator('.empty-state')
    await emptyState.getByRole('button', { name: 'Default day' }).click()
  } else {
    await page.getByRole('complementary').getByRole('button', { name: 'Generate day' }).click()
  }

  const modal = page.getByRole('dialog', { name: 'Are your goals attainable?' })
  await expect(modal).toBeVisible()
  await expect(modal.getByRole('heading', { name: 'Are your goals attainable?' })).toBeVisible()
  await expect(modal.getByText("It's easy for the goal system to get clogged. From our experience, goals work best when they are:")).toBeVisible()
  await expect(modal.getByRole('heading', { name: 'Goal check-in' })).toHaveCount(0)
  await expect(modal.getByRole('heading', { name: 'Goals to review' })).toHaveCount(0)
  await expect(modal.getByText('Call someone').locator('..')).toContainText('5 days overdue')
  await expect(modal.getByText('Draw briefly').locator('..')).toContainText('4 days missed')
  await expect(modal.locator('.mascot img')).toBeVisible()
  await expect.poll(async () => {
    const mascot = await modal.locator('.mascot').boundingBox()
    const heading = await modal.getByRole('heading', { name: 'Are your goals attainable?' }).boundingBox()
    return Boolean(mascot && heading && mascot.y + mascot.height <= heading.y)
  }).toBe(true)
  await expect(modal.getByTestId('goal-review-sizing')).toHaveCount(0)
  await expect(modal).toHaveCSS('--overlay-max-width', '1096px')
  await expect(modal).toHaveCSS('--overlay-height', '705px')
  await expect(modal.locator('.modal-resize-handle, .column-resize-handle, .mascot-resize-handle')).toHaveCount(0)
  const closePlacement = await modal.evaluate((element) => {
    const modalBounds = element.getBoundingClientRect()
    const closeBounds = element.querySelector<HTMLElement>('.overlay-floating-close')?.getBoundingClientRect()
    return closeBounds
      ? {
          leftGap: closeBounds.left - modalBounds.left,
          rightGap: modalBounds.right - closeBounds.right,
        }
      : null
  })
  expect(closePlacement).not.toBeNull()
  expect(closePlacement?.leftGap).toBeGreaterThanOrEqual(10)
  expect(closePlacement?.leftGap).toBeLessThanOrEqual(12)
  expect(closePlacement?.rightGap).toBeGreaterThan(100)
  await expect.poll(() => modal.locator('.goals-to-review ul').evaluate(
    (element) => element.scrollHeight > element.clientHeight,
  )).toBe(true)
  await expect.poll(() => modal.locator('.overlay-body').evaluate(
    (element) => element.scrollHeight <= element.clientHeight + 1,
  )).toBe(true)

  await expect.poll(() => page.evaluate(() => {
    const state = JSON.parse(localStorage.getItem('balance.appState.v1') || '{}')
    return state.goals.every((goal: { presentationTrackingStartedAt?: string }) => Boolean(goal.presentationTrackingStartedAt))
  })).toBe(true)

  if (testInfo.project.name === 'desktop') {
    const panels = await modal.locator('.review-layout').evaluate((element) => {
      const guidance = element.querySelector<HTMLElement>('.guidance')!
      const goals = element.querySelector<HTMLElement>('.goals-to-review')!
      return [guidance.getBoundingClientRect().width, goals.getBoundingClientRect().width]
    })
    expect(Math.abs(panels[0] / panels[1] - 639 / 407)).toBeLessThan(0.01)
    expect(await modal.locator('.mascot').evaluate((element) => parseFloat(getComputedStyle(element).height))).toBeCloseTo(393, 1)

    await page.getByRole('complementary').getByRole('button', { name: 'Goals', exact: true }).click()
    await expect(modal).toHaveCount(0)
    await openView(page, 'Today')
    await expect(modal).toBeVisible()
  }

  await page.screenshot({
    path: `artifacts/visual-smoke/${testInfo.project.name}-goal-doability-review.png`,
    fullPage: true,
  })

  const originalItems = await page.evaluate((selectedDay) => {
    const state = JSON.parse(localStorage.getItem('balance.appState.v1') || '{}')
    return state.plans.find((plan: { date: string }) => plan.date === selectedDay).items
  }, selectedDay)
  const addButton = modal.getByRole('button', { name: 'Add Call someone to this day', exact: true })
  await expect(addButton).toHaveText('Add')
  await addButton.click()
  await expect(addButton).toHaveText('Added!')
  await expect(addButton).toBeDisabled()
  await page.clock.fastForward(2100)
  await expect(addButton).toHaveText('Add')
  await expect(addButton).toBeEnabled()
  await modal.getByRole('button', { name: 'Add Draw briefly to this day', exact: true }).click()
  await expect(modal).toBeVisible()
  await expect.poll(() => page.evaluate((selectedDay) => {
    const state = JSON.parse(localStorage.getItem('balance.appState.v1') || '{}')
    return state.plans.find((plan: { date: string }) => plan.date === selectedDay).items
  }, selectedDay)).toEqual([
    expect.objectContaining({ text: 'Draw briefly', done: false, children: [] }),
    expect.objectContaining({ text: 'Call someone', done: false, children: [] }),
    ...originalItems,
  ])

  await modal.getByRole('button', { name: 'Review Call someone: 5 days overdue' }).click()
  await expect(modal).toHaveCount(0)
  if (testInfo.project.name === 'desktop') {
    await expect(page.getByRole('complementary').getByRole('button', { name: 'Goals', exact: true })).toHaveClass(/active/)
  }
  await expect(page.locator('.goal-card[data-goal-id="goal_legacy"]')).toHaveClass(/goal-card-focus/)

  if (testInfo.project.name === 'mobile') {
    await page.getByRole('button', { name: 'Open navigation' }).click()
    await page.getByRole('complementary', { name: 'Primary navigation drawer' })
      .getByRole('button', { name: 'Today', exact: true })
      .click()
  } else {
    await openView(page, 'Today')
  }
  await expect(modal).toBeVisible()
  await expect(modal.getByRole('button', { name: 'Review Call someone: 5 days overdue' })).toBeVisible()
})

test('goal rhythm hover text includes match keywords', async ({ page }) => {
  await createGoal(page, 'Exercise', 3, 'lift, swim')
  await openView(page, 'Today')

  await expect(page.locator('.goal-history-name', { hasText: 'Exercise' })).toHaveAttribute(
    'title',
    'Exercise: every 3 days\n2 days left before default\nMatch keywords: lift, swim',
  )
})

test('goal rhythm bolds the current day and keeps it bold when another day is selected', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-06-16T12:00:00') })
  await page.evaluate(() => localStorage.clear())
  await page.reload()

  await createGoal(page, 'Exercise', 3, 'lift, swim')
  await openView(page, 'Today')

  // The current day owns the `today` class and bold text, regardless of which
  // day is selected.
  const todayHead = page.locator('.goal-date-head.today')
  await expect(todayHead).toHaveCount(1)
  await expect(todayHead).toHaveClass(/viewed/)
  await expect(todayHead.locator('strong')).toHaveCSS('font-weight', '700')

  const todayDate = (await todayHead.getAttribute('data-goal-date')) ?? todayISO()
  const tomorrow = addDays(todayDate, 1)

  await page.getByRole('textbox', { name: 'Day date', exact: true }).fill(tomorrow)

  const tomorrowHead = page.locator(`.goal-date-head[data-goal-date="${tomorrow}"]`)
  await expect(tomorrowHead).toHaveClass(/viewed/)
  await expect(tomorrowHead).not.toHaveClass(/today/)
  await expect(tomorrowHead.locator('strong')).toHaveCSS('font-weight', '600')
  // The dashed viewed-day outline sits over the selected day's cell.
  await expect.poll(async () => {
    // Title-scoped to this goal's row: the starter goal also has a cell for that day.
    const cell = await page.locator(`.goal-day-cell[title*="Exercise · ${tomorrow}"]`).boundingBox()
    const marker = await page.locator('.goal-viewed-day-marker').first().boundingBox()
    return cell && marker ? Math.round(marker.x - cell.x) : null
  }).toBe(2)

  // Selecting another day moves the highlight but not the bold current-day mark.
  await expect(todayHead).not.toHaveClass(/viewed/)
  await expect(todayHead).toHaveClass(/today/)
  await expect(todayHead.locator('strong')).toHaveCSS('font-weight', '700')
})

test('goal rhythm leaves space between adjacent two-digit August date labels', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop', 'Goal Rhythm is desktop-only')
  await page.clock.install({ time: new Date('2026-08-10T12:00:00') })
  await page.evaluate(() => localStorage.clear())
  await page.reload()

  await createGoal(page, 'Exercise', 3, 'lift, swim')
  await openView(page, 'Today')

  const augustTenth = page.locator('.goal-date-head[data-goal-date="2026-08-10"] strong')
  const augustEleventh = page.locator('.goal-date-head[data-goal-date="2026-08-11"] strong')
  await expect(augustTenth).toHaveText('Aug 10')
  await expect(augustEleventh).toHaveText('Aug 11')

  const labelGap = await augustTenth.evaluate((label, nextSelector) => {
    const nextLabel = document.querySelector<HTMLElement>(nextSelector)
    if (!nextLabel) throw new Error(`Missing adjacent date label: ${nextSelector}`)
    const textBounds = (element: Element) => {
      const range = document.createRange()
      range.selectNodeContents(element)
      return range.getBoundingClientRect()
    }
    return textBounds(nextLabel).left - textBounds(label).right
  }, '.goal-date-head[data-goal-date="2026-08-11"] strong')

  expect(labelGap).toBeGreaterThanOrEqual(2.5)
})

test('goal rhythm grows a column for the new day after the clock rolls over', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-06-16T12:00:00') })
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()

  await createGoal(page, 'Exercise', 1, 'lift, swim')
  await openView(page, 'Today')

  await expect(page.locator('.goal-date-head[data-goal-date="2026-06-16"]')).toHaveCount(1)
  await expect(page.locator('.goal-date-head[data-goal-date="2026-06-17"]').first()).toHaveClass(/future/)

  // The day rolls over while the app stays open. Without a reactive clock the
  // date list would stay anchored to the previous day.
  await page.clock.setFixedTime(new Date('2026-06-17T12:00:00'))
  await page.clock.runFor(61_000)

  await expect(page.locator('.goal-date-head[data-goal-date="2026-06-17"]').first()).not.toHaveClass(/future/)
  await expect(page.locator('.goal-date-head[data-goal-date="2026-06-17"].today')).toHaveCount(1)
})

test('long tasks use a vertical desktop goal stack and a wrapping mobile goal row', async ({ page }, testInfo) => {
  const taskText = [
    'Stack the research notes into a careful project update that explains every open question,',
    'captures the decisions from the longer planning conversation, and records the follow-up work',
    'for the design review, implementation pass, documentation pass, and final release checklist.',
  ].join(' ')

  await page.evaluate((text) => {
    const state = JSON.parse(localStorage.getItem('balance.appState.v1') || '{}')
    const date = new Date().toISOString().slice(0, 10)
    const timestamp = new Date().toISOString()

    state.activePlanDate = date
    state.plans = [
      {
        id: 'long_goal_plan',
        date,
        dailyReminder: '',
        items: [
          {
            id: 'long_goal_item',
            text,
            html: text,
            done: false,
            startMinutes: null,
            endMinutes: null,
            children: [],
          },
        ],
      },
    ]
    state.goals = ['Health routines', 'Creative practice', 'Personal projects'].map((name, index) => ({
      id: `stacked_goal_${index}`,
      name,
      cadenceDays: 1,
      matchTerms: ['stack'],
      matchTermsHtml: 'stack',
      hue: 80 + index * 90,
      lightness: 50,
      activityPeriods: [{ startDate: date, endDate: null }],
      createdAt: timestamp,
      updatedAt: timestamp,
    }))
    state.goalCompletions = []
    localStorage.setItem('balance.appState.v1', JSON.stringify(state))
  }, taskText)
  await page.reload()

  const row = page.locator('[data-plan-item-id="long_goal_item"]')
  const badges = row.locator('.plan-goal-badge')
  await expect(badges).toHaveCount(3)

  const geometry = await row.evaluate((element) => {
    const text = element.querySelector<HTMLElement>('.item-text')
    const badgeElements = Array.from(element.querySelectorAll<HTMLElement>('.plan-goal-badge'))
    if (!text || badgeElements.length !== 3) throw new Error('Missing long task layout elements')

    const textRect = text.getBoundingClientRect()
    const badgeRects = badgeElements.map((badge) => badge.getBoundingClientRect())
    return {
      textHeight: textRect.height,
      textBottom: textRect.bottom,
      badgeStackHeight: badgeRects.reduce((height, rect) => height + rect.height, 0) + 8,
      badgeRights: badgeRects.map((rect) => rect.right),
      badgeTops: badgeRects.map((rect) => rect.top),
    }
  })

  if (testInfo.project.name === 'desktop') {
    expect(geometry.textHeight).toBeGreaterThanOrEqual(geometry.badgeStackHeight)
    expect(Math.max(...geometry.badgeRights) - Math.min(...geometry.badgeRights)).toBeLessThanOrEqual(1)
    expect(geometry.badgeTops[1]).toBeGreaterThan(geometry.badgeTops[0])
    expect(geometry.badgeTops[2]).toBeGreaterThan(geometry.badgeTops[1])
  } else {
    expect(Math.abs(geometry.badgeTops[1] - geometry.badgeTops[0])).toBeLessThanOrEqual(1)
    expect(geometry.badgeTops[2]).toBeGreaterThan(geometry.badgeTops[1])
    expect(geometry.badgeTops[0]).toBeGreaterThanOrEqual(geometry.textBottom)
  }

  await page.screenshot({
    path: `artifacts/visual-smoke/${testInfo.project.name}-long-task-stacked-goals.png`,
    fullPage: true,
  })
})

test('goal rhythm uses one smooth scroll surface across its name and timeline panes', async ({ page }, testInfo) => {
  await selectDeviceThemeForTest(page, 'iridescent')
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'iridescent')
  const historyStart = addDays(todayISO(), -365)

  await page.evaluate((historyStart) => {
    const state = JSON.parse(localStorage.getItem('balance.appState.v1') || '{}')
    const timestamp = new Date().toISOString()
    state.goals = Array.from({ length: 24 }, (_, index) => ({
      id: `goal_scroll_${index}`,
      name: `Scroll goal ${index + 1}`,
      cadenceDays: 1,
      matchTerms: [`scroll-${index + 1}`],
      hue: index * 15,
      activityPeriods: [{ startDate: historyStart, endDate: null }],
      createdAt: timestamp,
      updatedAt: timestamp,
    }))
    state.goalCompletions = []
    localStorage.setItem('balance.appState.v1', JSON.stringify(state))
  }, historyStart)
  await page.reload()

  const timeline = page.locator('.goal-history-scroll')
  const names = page.locator('.goal-history-name-pane')
  const firstName = page.locator('.goal-history-name').first()
  await expect(page.locator('.goal-day-cell.overdue').first()).toBeVisible()
  await expect(firstName).toHaveCSS('position', 'static')
  await expect.poll(() => goalRhythmPaneGap(page)).toBeLessThanOrEqual(1)

  const scrollOwnership = await page.evaluate(() => {
    const scroller = document.querySelector<HTMLElement>('.goal-history-scroll')
    const nameList = document.querySelector<HTMLElement>('.goal-history-name-scroll')
    const timelinePane = document.querySelector<HTMLElement>('.goal-history-timeline')
    if (!scroller || !nameList || !timelinePane) throw new Error('Could not find Goal Rhythm panes')
    return {
      scrollerOverflowY: getComputedStyle(scroller).overflowY,
      nameOverflowY: getComputedStyle(nameList).overflowY,
      timelineOverflowY: getComputedStyle(timelinePane).overflowY,
    }
  })
  expect(scrollOwnership).toEqual({
    scrollerOverflowY: 'auto',
    nameOverflowY: 'visible',
    timelineOverflowY: 'visible',
  })
  await expect(page.locator('.goal-history-corner')).toHaveCount(0)
  await expect(page.locator('.goal-history-name-backdrop')).toHaveCount(1)
  await expect(page.locator('.goal-history-name-header')).toHaveCount(1)

  const rowGeometry = await page.evaluate(() => {
    const nameRows = [...document.querySelectorAll<HTMLElement>('.goal-history-name')]
    const dayRows = [...document.querySelectorAll<HTMLElement>('.goal-history-day-row')]
    return nameRows.slice(0, 12).map((nameRow, index) => {
      const activeCell = dayRows[index]?.querySelector<HTMLElement>('.goal-day-cell.active')
      if (!activeCell) throw new Error(`Could not find active cell for row ${index}`)
      const nameRect = nameRow.getBoundingClientRect()
      const cellRect = activeCell.getBoundingClientRect()
      return {
        top: Math.abs(Math.round(nameRect.top - cellRect.top)),
        height: Math.abs(Math.round(nameRect.height - cellRect.height)),
      }
    })
  })
  expect(rowGeometry.every(({ top, height }) => top === 0 && height === 0)).toBe(true)

  const oldestCell = timeline.locator(`.goal-day-cell[title^="Scroll goal 1 · ${historyStart} ·"]`)
  const currentCell = timeline.locator(`.goal-day-cell[title^="Scroll goal 1 · ${todayISO()} ·"]`)
  await expect(currentCell).toHaveCount(1)
  await expect(oldestCell).toHaveCount(0)
  const nameBox = await names.boundingBox()
  const scrollBox = await timeline.boundingBox()
  if (!nameBox || !scrollBox) throw new Error('Could not measure Goal Rhythm panes')

  await timeline.evaluate((element) => {
    element.scrollLeft = 0
    element.scrollTop = 0
  })
  await expect(oldestCell).toHaveCount(1)
  await expect(currentCell).toHaveCount(0)
  await page.mouse.move(nameBox.x + nameBox.width / 2, nameBox.y + Math.min(70, nameBox.height / 2))
  await page.mouse.wheel(0, 180)
  await expect.poll(() => timeline.evaluate((element) => element.scrollTop)).toBeGreaterThan(0)
  await expect.poll(() => goalRhythmScrollTopDifference(page)).toBe(0)

  const afterNameScroll = await timeline.evaluate((element) => element.scrollTop)
  await page.mouse.move(
    scrollBox.x + nameBox.width + Math.min(60, Math.max(1, scrollBox.width - nameBox.width) / 2),
    scrollBox.y + Math.min(70, scrollBox.height / 2),
  )
  await page.mouse.wheel(0, 180)
  await expect.poll(() => timeline.evaluate((element) => element.scrollTop)).toBeGreaterThan(afterNameScroll)
  await expect.poll(() => goalRhythmScrollTopDifference(page)).toBe(0)

  const beforeReverse = await timeline.evaluate((element) => element.scrollTop)
  await page.mouse.move(nameBox.x + nameBox.width / 2, nameBox.y + Math.min(70, nameBox.height / 2))
  await page.mouse.wheel(0, -90)
  await expect.poll(() => timeline.evaluate((element) => element.scrollTop)).toBeLessThan(beforeReverse)
  await expect.poll(() => goalRhythmScrollTopDifference(page)).toBe(0)
  const stickyHeaderOffsets = await page.evaluate(() => {
    const scroller = document.querySelector<HTMLElement>('.goal-history-scroll')
    const names = document.querySelector<HTMLElement>('.goal-history-name-header')
    const dates = document.querySelector<HTMLElement>('.goal-history-date-row')
    if (!scroller || !names || !dates) throw new Error('Could not find Goal Rhythm headers')
    const scrollerTop = scroller.getBoundingClientRect().top
    return {
      names: Math.round(names.getBoundingClientRect().top - scrollerTop),
      dates: Math.round(dates.getBoundingClientRect().top - scrollerTop),
    }
  })
  expect(stickyHeaderOffsets).toEqual({ names: 0, dates: 0 })

  await timeline.evaluate((element) => {
    element.scrollLeft = element.scrollWidth - element.clientWidth
  })
  await expect.poll(() => goalRhythmPaneGap(page)).toBeLessThanOrEqual(1)
  await expect(currentCell).toHaveCount(1)
  const namePaneCoverage = await timeline.evaluate((element) => {
    element.scrollTop = element.scrollHeight - element.clientHeight
    const pane = document.querySelector<HTMLElement>('.goal-history-name-backdrop')
    if (!pane) throw new Error('Could not find Goal Rhythm name backdrop')
    const paneStyle = getComputedStyle(pane)
    const paneRect = pane.getBoundingClientRect()
    const scrollRect = element.getBoundingClientRect()
    return {
      topDifference: Math.round(paneRect.top - scrollRect.top),
      bottomDifference: Math.round(paneRect.bottom - scrollRect.bottom),
      backgroundColor: paneStyle.backgroundColor,
    }
  })
  expect(Math.abs(namePaneCoverage.topDifference)).toBeLessThanOrEqual(1)
  expect(Math.abs(namePaneCoverage.bottomDifference)).toBeLessThanOrEqual(1)
  expect(namePaneCoverage.backgroundColor).not.toMatch(/^rgba\(/)

  await page.screenshot({
    path: `artifacts/visual-smoke/${testInfo.project.name}-goal-rhythm-split-scroll.png`,
    fullPage: true,
  })
})

test('clicking a plan item goal badge reveals that goal in the rhythm panel', async ({ page }) => {
  await selectDeviceThemeForTest(page, 'iridescent')
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'iridescent')
  await generateDay(page)
  await createGoal(page, 'Exercise', 1, 'lift, swim')
  await openView(page, 'Today')

  const matchingText = await page.evaluate(() => {
    const state = JSON.parse(localStorage.getItem('balance.appState.v1') || '{}')
    return state.plans?.[0]?.items?.find((item: { text: string }) => /lift|swim/i.test(item.text))?.text ?? ''
  })
  expect(matchingText).not.toBe('')

  const row = page.getByRole('listitem', { name: `Plan item: ${matchingText}` })
  await row.getByRole('checkbox', { name: 'Complete item' }).check()

  const badge = row.locator('.plan-goal-badge', { hasText: 'Exercise' })
  await expect(badge).toBeVisible()

  const currentDate = await page.evaluate(() => {
    const state = JSON.parse(localStorage.getItem('balance.appState.v1') || '{}')
    return state.activePlanDate as string
  })
  await page.evaluate(({ currentDate, overdueStart }) => {
    const state = JSON.parse(localStorage.getItem('balance.appState.v1') || '{}')
    const exercise = state.goals?.find((goal: { name: string }) => goal.name === 'Exercise')
    if (!exercise) throw new Error('Expected the Exercise goal')

    const timestamp = new Date().toISOString()
    const decoys = Array.from({ length: 30 }, (_, index) => ({
      id: `goal_decoy_${index}`,
      name: `Decoy goal ${index + 1}`,
      nameHtml: `Decoy goal ${index + 1}`,
      cadenceDays: index < 20 ? 1 : 3,
      matchTerms: [`decoy-${index + 1}`],
      matchTermsHtml: `decoy-${index + 1}`,
      hue: index * 12,
      lightness: 50,
      activityPeriods: [{ startDate: index < 20 ? currentDate : overdueStart, endDate: null }],
      createdAt: timestamp,
      updatedAt: timestamp,
    }))
    state.goals = [...decoys.slice(0, 20), exercise, ...decoys.slice(20)]
    localStorage.setItem('balance.appState.v1', JSON.stringify(state))
  }, { currentDate, overdueStart: addDays(currentDate, -5) })
  await page.reload()
  await openView(page, 'Today')

  const goalRow = page.locator('.goal-history-name[data-goal-id]', { hasText: 'Exercise' })
  await expect(goalRow).toHaveCount(1)
  await expect(page.locator('.goal-history-name[data-goal-id]').first()).toContainText('Exercise')
  await scrollGoalRhythmAwayFromRow(page, 'Exercise')
  await expect.poll(() => goalRhythmRowIsFullyVisible(page, 'Exercise')).toBe(false)
  await expect(goalRow).not.toHaveClass(/goal-row-focus/)

  await page.keyboard.press('Alt+k')
  await expect(page.locator('.goal-history-panel')).toHaveCount(0)
  await page.evaluate(() => {
    const testWindow = window as Window & {
      goalHighlightAnimationStarts?: number
      goalHighlightAnimationEnds?: number
      goalRevealEventOrder?: string[]
    }
    testWindow.goalHighlightAnimationStarts = 0
    testWindow.goalHighlightAnimationEnds = 0
    testWindow.goalRevealEventOrder = []
    document.addEventListener('scroll', (event) => {
      if (
        event.target instanceof HTMLElement
        && event.target.matches('.goal-history-scroll')
        && !testWindow.goalRevealEventOrder?.includes('scroll')
      ) {
        // animationstart is dispatched asynchronously and can trail the scroll
        // event under load, so a highlight class already applied when the
        // scroll lands also counts as the highlight coming first.
        const highlightedRow = [...document.querySelectorAll('.goal-history-name[data-goal-id].goal-row-focus')]
          .some((row) => row.textContent?.includes('Exercise'))
        if (highlightedRow && !testWindow.goalRevealEventOrder?.includes('highlight')) {
          testWindow.goalRevealEventOrder?.push('highlight')
        }
        testWindow.goalRevealEventOrder?.push('scroll')
      }
    }, true)
    document.addEventListener('animationstart', (event) => {
      const target = event.target
      if (
        event.animationName === 'goal-reveal-highlight-fade'
        && target instanceof HTMLElement
        && target.matches('.goal-history-name[data-goal-id]')
        && target.textContent?.includes('Exercise')
      ) {
        testWindow.goalHighlightAnimationStarts = (testWindow.goalHighlightAnimationStarts ?? 0) + 1
        if (!testWindow.goalRevealEventOrder?.includes('highlight')) testWindow.goalRevealEventOrder?.push('highlight')
      }
    })
    document.addEventListener('animationend', (event) => {
      const target = event.target
      if (
        event.animationName === 'goal-reveal-highlight-fade'
        && target instanceof HTMLElement
        && target.matches('.goal-history-name[data-goal-id]')
        && target.textContent?.includes('Exercise')
      ) {
        testWindow.goalHighlightAnimationEnds = (testWindow.goalHighlightAnimationEnds ?? 0) + 1
      }
    })
  })

  await badge.click()
  await expect(page.locator('.goal-history-panel')).toBeVisible()
  await expect(goalRow).toHaveClass(/goal-row-focus/)
  await expect.poll(() => goalRhythmRowCenterOffset(page, 'Exercise')).toBeLessThanOrEqual(1)
  expect(await goalRhythmScrollTopDifference(page)).toBe(0)
  await expect.poll(() => goalHighlightAnimationStarts(page)).toBe(1)
  const fadingRowOpacity = await goalRevealHighlightOpacityPartWayThroughFade(goalRow)
  expect(fadingRowOpacity).toBeGreaterThan(0)
  expect(fadingRowOpacity).toBeLessThan(1)
  await expect(goalRow).not.toHaveClass(/goal-row-focus/)
  await expect.poll(() => goalHighlightAnimationEnds(page)).toBe(1)

  await scrollGoalRhythmAwayFromRow(page, 'Exercise')
  await expect.poll(() => goalRhythmRowIsFullyVisible(page, 'Exercise')).toBe(false)
  await page.evaluate(async () => {
    // Scroll events are dispatched on the next frame; let the scroll-away
    // event land before clearing so it is not mistaken for the reveal.
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    const testWindow = window as Window & { goalRevealEventOrder?: string[] }
    testWindow.goalRevealEventOrder = []
  })
  await badge.click()
  await expect(goalRow).toHaveClass(/goal-row-focus/)
  await expect.poll(() => goalRhythmRowCenterOffset(page, 'Exercise')).toBeLessThanOrEqual(1)
  await expect.poll(() => goalRevealEventOrder(page)).toEqual(['highlight', 'scroll'])
  expect(await goalRhythmScrollTopDifference(page)).toBe(0)

  const rhythmSearch = page.getByRole('searchbox', { name: 'Search goals' })
  await rhythmSearch.fill('Decoy goal 1')
  await expect(goalRow).toHaveCount(0)
  await badge.click()
  await expect(rhythmSearch).toHaveValue('')
  await expect(goalRow).toHaveCount(1)
  await expect.poll(() => goalRhythmRowCenterOffset(page, 'Exercise')).toBeLessThanOrEqual(1)
})

test('clicking an unchecked goal preview reveals that goal in the rhythm panel', async ({ page }) => {
  await generateDay(page)
  await createGoal(page, 'Exercise', 1, 'lift, swim')
  await openView(page, 'Today')

  const matchingText = await page.evaluate(() => {
    const state = JSON.parse(localStorage.getItem('balance.appState.v1') || '{}')
    return state.plans?.[0]?.items?.find((item: { text: string }) => /lift|swim/i.test(item.text))?.text ?? ''
  })
  expect(matchingText).not.toBe('')

  const row = page.getByRole('listitem', { name: `Plan item: ${matchingText}` })
  const goalPreview = row.getByRole('button', { name: 'Exercise — show in goal rhythm' })
  await expect(goalPreview).toBeVisible()

  const goalRow = page.locator('.goal-history-name[data-goal-id]', { hasText: 'Exercise' })
  await expect(goalRow).not.toHaveClass(/goal-row-focus/)

  await goalPreview.click()
  await expect(goalRow).toHaveClass(/goal-row-focus/)
})

test('clicking a goal card background reveals it without making field labels focus inputs', async ({ page }) => {
  await createGoal(page, 'Exercise', 3, 'lift, swim')

  const card = page.locator('.goal-card', { has: page.getByLabel('Goal name: Exercise') })
  // Goal Rhythm is hidden outside Today, so a card click cannot focus a cached row.
  await card.locator('.goal-card-accent').click()
  await expect(page.locator('.goal-history-name[data-goal-id]:visible')).toHaveCount(0)

  const cadenceInput = page.getByLabel('Cadence days for Exercise')
  await card.getByText('Complete every', { exact: true }).click()
  await expect(cadenceInput).not.toBeFocused()
  await cadenceInput.click()
  await expect(cadenceInput).toBeFocused()

  const startInput = page.getByLabel('Start date for Exercise')
  await card.getByText('Started on', { exact: true }).click()
  await expect(startInput).not.toBeFocused()
  await startInput.click()
  await expect(startInput).toBeFocused()
})

test('clicking a goal rhythm row scrolls to that goal on the goals page', async ({ page }) => {
  await selectDeviceThemeForTest(page, 'iridescent')
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'iridescent')
  const targetGoal = 'Goal 18'

  // Goal creation is covered elsewhere; this fixture needs enough cards to
  // scroll without spending the navigation test's budget on 28 UI submissions.
  await openView(page, 'Goals')
  const goals = Array.from({ length: 28 }, (_, index) => makeGoal(
    `Goal ${index + 1}`, 1, [`goal-${index + 1}`], 180, 50, todayISO(), `scroll-goal-${index + 1}`,
  ))
  await page.evaluate((goals) => {
    const state = JSON.parse(localStorage.getItem('balance.appState.v1')!)
    state.goals.push(...goals)
    localStorage.setItem('balance.appState.v1', JSON.stringify(state))
  }, goals)
  await page.reload()
  await openView(page, 'Goals')
  await expect(page.locator('.goal-card')).toHaveCount(29)

  await openView(page, 'Today')
  const targetRow = page.locator('.goal-history-name[data-goal-id]', { hasText: targetGoal })
  const targetCard = page.locator('.goal-card', { has: page.getByLabel(`Goal name: ${targetGoal}`) })

  await targetRow.getByText(targetGoal, { exact: true }).click()
  await expect(page.locator('.primary-nav > button.active')).toContainText('Goals')
  await expect(targetCard).toHaveClass(/goal-card-focus/)
  await expect.poll(() => goalCardCenterOffset(page, targetGoal)).toBeLessThanOrEqual(1)
  const highlightedCard = await targetCard.evaluate((element) => {
    const highlight = getComputedStyle(element, '::before')
    return {
      animationDuration: highlight.animationDuration,
      animationName: highlight.animationName,
      backgroundImage: highlight.backgroundImage,
      opacity: Number(highlight.opacity),
    }
  })
  expect(highlightedCard.animationName).toBe('goal-card-highlight-fade')
  expect(highlightedCard.animationDuration).toBe('1.6s')
  expect(highlightedCard.backgroundImage).toContain('linear-gradient')
  // The highlight is already fading while the scroll assertion settles.
  expect(highlightedCard.opacity).toBeGreaterThan(0)
  await expect(targetCard).not.toHaveClass(/goal-card-focus/)

  // Goal Rhythm remains mounted on desktop, and lives on Today on mobile.
  await openView(page, 'Today')
  await resetActiveScrollTop(page)
  await targetRow.getByText(targetGoal, { exact: true }).click()
  await expect(targetCard).toHaveClass(/goal-card-focus/)
  await expect.poll(() => goalCardCenterOffset(page, targetGoal)).toBeLessThanOrEqual(1)
})

test('goal cards copy their current title outside the editor without navigating', async ({ page }) => {
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin: playwrightOrigin })
  await createGoal(page, 'Exercise', 3, 'lift, swim')
  const card = page.locator('.goal-card').filter({ hasText: 'Exercise' })
  const editor = card.getByRole('textbox', { name: 'Goal name: Exercise', exact: true })
  const copyButton = card.getByRole('button', { name: 'Copy Exercise', exact: true })
  const editorBounds = (await editor.boundingBox())!
  const buttonBounds = (await copyButton.boundingBox())!
  expect(buttonBounds.x).toBeGreaterThanOrEqual(editorBounds.x + editorBounds.width)
  expect(buttonBounds.x - editorBounds.x - editorBounds.width).toBeLessThanOrEqual(12)
  await expect(editor.locator('button')).toHaveCount(0)
  await copyButton.click()
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe('Exercise')
  await expect(copyButton).toHaveAttribute('title', 'Copied goal name')
  await expect(copyButton.locator('svg')).toBeVisible()
  await expect(card).toBeVisible()

  const longName = 'Exercise with a very long goal title that needs to fit on a narrow mobile card'
  await editor.fill(longName)
  await page.keyboard.press('Tab')
  const renamedButton = card.getByRole('button', { name: `Copy ${longName}`, exact: true })
  await expect(renamedButton).toBeInViewport()
  await renamedButton.press('Enter')
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(longName)
  expect((await renamedButton.boundingBox())!.width).toBeCloseTo(buttonBounds.width, 1)
  await expect(card).toBeVisible()
})

test('goal rhythm copy button copies the goal name without opening the row', async ({ page }) => {
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin: playwrightOrigin })
  await createGoal(page, 'Exercise', 3, 'lift, swim')
  await openView(page, 'Today')

  const row = page.locator('.goal-history-name[data-goal-id]', { hasText: 'Exercise' })
  const copyButton = row.getByRole('button', { name: 'Copy Exercise' })
  await expect(copyButton.locator('svg')).toBeVisible()

  const buttonIsLeftOfCadence = await row.evaluate((element) => {
    const button = element.querySelector<HTMLElement>('.goal-copy-button')
    const cadence = Array.from(element.querySelectorAll('small')).find((small) => small.textContent === '3d')
    if (!button || !cadence) return false
    return button.getBoundingClientRect().right <= cadence.getBoundingClientRect().left
  })
  expect(buttonIsLeftOfCadence).toBe(true)

  await copyButton.click()
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe('Exercise')
  await expect(copyButton).toHaveAttribute('title', 'Copied goal name')
  await expect(page.locator('.primary-nav > button.active')).toContainText('Today')

  await row.click()
  await expect(page.locator('.primary-nav > button.active')).toContainText('Goals')
})

const linkedExerciseHtml = '<a href="https://example.com/exercise" target="_blank" rel="noreferrer">Exercise</a>'

async function linkGoalName(page: Page, name: string, nameHtml: string) {
  await page.evaluate(({ name, nameHtml }) => {
    const state = JSON.parse(localStorage.getItem('balance.appState.v1') || '{}')
    state.goals = state.goals.map((goal: { name: string }) => (goal.name === name ? { ...goal, nameHtml } : goal))
    localStorage.setItem('balance.appState.v1', JSON.stringify(state))
  }, { name, nameHtml })
  await page.reload()
}

test('dragging a goal rhythm goal onto a task appends its linked title', async ({ page }) => {
  await generateDay(page)
  await createGoal(page, 'Exercise', 3, 'lift, swim')
  await linkGoalName(page, 'Exercise', linkedExerciseHtml)
  await openView(page, 'Today')

  const firstItem = await page.evaluate(() => {
    const state = JSON.parse(localStorage.getItem('balance.appState.v1') || '{}')
    const item = state.plans?.[0]?.items?.[0]
    return { id: item?.id ?? '', text: item?.text ?? '' }
  })
  expect(firstItem.text).not.toBe('')

  const goalRow = page.locator('.goal-history-name[data-goal-id]', { hasText: 'Exercise' })
  const taskRow = page.locator(`[data-plan-item-id="${firstItem.id}"]`)
  await goalRow.dragTo(taskRow.locator('.item-text'))

  const expected = `${firstItem.text} - Exercise`
  await expect(taskRow.locator('.item-text')).toHaveText(expected)
  await expect(taskRow.locator('.item-text').getByRole('link', { name: 'Exercise' })).toHaveAttribute('href', 'https://example.com/exercise')
  await expect(taskRow).not.toHaveClass(/goal-drop-target/)
  await expect
    .poll(() => page.evaluate((itemId) => {
      const state = JSON.parse(localStorage.getItem('balance.appState.v1') || '{}')
      return state.plans?.[0]?.items?.find((item: { id: string }) => item.id === itemId)?.text ?? ''
    }, firstItem.id))
    .toBe(expected)
  await expect(page.locator('.primary-nav > button.active')).toContainText('Today')
})

test('dragging a goal rhythm goal to a task edge inserts it as its own task', async ({ page }) => {
  await generateDay(page)
  await createGoal(page, 'Exercise', 3, 'lift, swim')
  await linkGoalName(page, 'Exercise', linkedExerciseHtml)
  await openView(page, 'Today')

  const readRootItems = () => page.evaluate(() => {
    const state = JSON.parse(localStorage.getItem('balance.appState.v1') || '{}')
    return (state.plans?.[0]?.items ?? []).map((item: { id: string; text: string }) => ({ id: item.id, text: item.text }))
  })
  const before = await readRootItems()
  expect(before.length).toBeGreaterThan(1)

  const goalRow = page.locator('.goal-history-name[data-goal-id]', { hasText: 'Exercise' })
  const taskRow = page.locator(`[data-plan-item-id="${before[1].id}"]`)
  const box = (await taskRow.boundingBox())!
  await goalRow.hover()
  await page.mouse.down()
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 5 })
  await expect(taskRow).toHaveClass(/goal-drop-target/)
  await page.mouse.move(box.x + box.width / 2, box.y + 2, { steps: 3 })
  await expect(taskRow).toHaveClass(/drop-before/)
  await expect(taskRow).not.toHaveClass(/goal-drop-target/)
  await page.mouse.up()

  await expect.poll(async () => (await readRootItems()).map((item: { text: string }) => item.text))
    .toEqual([before[0].text, 'Exercise', ...before.slice(1).map((item: { text: string }) => item.text)])
  await expect(taskRow.locator('.item-text')).toHaveText(before[1].text)
  await expect(taskRow).not.toHaveClass(/drop-before/)
  const insertedId = (await readRootItems())[1].id
  await expect(page.locator(`[data-plan-item-id="${insertedId}"] .item-text`).first().getByRole('link', { name: 'Exercise' }))
    .toHaveAttribute('href', 'https://example.com/exercise')
})

test('goal rhythm uses dark segment and open-circle colors in dark mode', async ({ page }) => {
  await page.addInitScript(() => { Math.random = () => 165 / 360 })
  await page.reload()
  await page.emulateMedia({ colorScheme: 'dark' })
  await createGoal(page, 'Exercise', 3, 'lift, swim')
  await openView(page, 'Today')

  const activeCell = page.locator('.goal-day-cell.active').first()
  await expect(activeCell).toBeVisible()
  await expect(activeCell).toHaveCSS('background-color', 'rgb(23, 79, 65)')
  await expect(activeCell.locator('.goal-cell-mark.open')).toHaveCSS('border-color', 'rgba(58, 136, 116, 0.7)')
})

test('goal cards show their saved completion count and due date without frozen-history text', async ({ page }) => {
  await createGoal(page, 'Exercise', 3, 'lift, swim')
  const meta = goalCard(page, 'Exercise').locator('.goal-card-meta')
  await expect(meta).toHaveText(['0 saved completions', 'Due in 2 days'])
  await page.getByLabel('Cadence days for Exercise').fill('1')
  await page.getByLabel('Cadence days for Exercise').press('Enter')
  await expect(meta.last()).toHaveText('Due today')
  await expect(page.getByLabel('Matching terms for Exercise')).toHaveCSS('cursor', 'text')
  await expect(page.getByText(/history before .* is frozen/i)).toHaveCount(0)
})

test('iridescent goal cards do not draw a decorative corner outline', async ({ page }) => {
  await selectDeviceThemeForTest(page, 'iridescent')
  await createGoal(page, 'Exercise', 3, 'lift, swim')

  const card = goalCard(page, 'Exercise')
  await expect(card).toHaveCSS('border-color', 'rgb(221, 211, 230)')
  await expect.poll(() => card.evaluate((element) => getComputedStyle(element, '::after').content)).toBe('none')
})

test('long goal names truncate without overlapping status or archive actions', async ({ page }) => {
  const name = 'Build a thoughtful and sustainable creative practice that supports every ambitious project without losing sight of rest and reflection'
  await createGoal(page, name, 3, 'creative')
  const card = goalCard(page, name)
  await card.getByRole('button', { name: 'Archive', exact: true }).click()

  const layout = await card.evaluate((element) => {
    const nameEditor = element.querySelector<HTMLElement>('.goal-name-input')
    const status = element.querySelector<HTMLElement>('.goal-state')
    const actions = element.querySelector<HTMLElement>('.goal-card-actions')
    if (!nameEditor || !status || !actions) throw new Error('Expected complete goal card')

    const overlaps = (left: DOMRect, right: DOMRect) => !(
      left.right <= right.left || right.right <= left.left || left.bottom <= right.top || right.bottom <= left.top
    )
    const nameRect = nameEditor.getBoundingClientRect()
    const statusRect = status.getBoundingClientRect()
    const actionsRect = actions.getBoundingClientRect()
    return {
      truncated: nameEditor.scrollWidth > nameEditor.clientWidth,
      nameOverlapsStatus: overlaps(nameRect, statusRect),
      nameOverlapsActions: overlaps(nameRect, actionsRect),
      statusOverlapsActions: overlaps(statusRect, actionsRect),
    }
  })

  expect(layout).toEqual({
    truncated: true,
    nameOverlapsStatus: false,
    nameOverlapsActions: false,
    statusOverlapsActions: false,
  })
  await expect(card.locator('.goal-name-input')).toHaveCSS('text-overflow', 'ellipsis')

  const nameEditor = card.locator('.goal-name-input')
  await nameEditor.click()
  await expect(nameEditor).toBeFocused()
  await expect(nameEditor).toHaveCSS('text-overflow', 'clip')
  await expect(nameEditor).toHaveCSS('white-space', 'normal')
  await expect.poll(() => nameEditor.evaluate((element) => {
    const style = getComputedStyle(element)
    const lineHeight = Number.parseFloat(style.lineHeight) || Number.parseFloat(style.fontSize) * 1.2
    const singleLineHeight = lineHeight + Number.parseFloat(style.paddingTop) + Number.parseFloat(style.paddingBottom)
    return {
      fullyVisible: element.scrollWidth <= element.clientWidth && element.scrollHeight <= element.clientHeight,
      wraps: element.clientHeight > singleLineHeight + 1,
    }
  })).toEqual({ fullyVisible: true, wraps: true })

  await card.locator('.goal-card-meta').first().click()
  await expect(nameEditor).not.toBeFocused()
  await expect(nameEditor).toHaveCSS('text-overflow', 'ellipsis')
})

async function createGoal(page: import('@playwright/test').Page, name: string, cadenceDays: number, terms: string) {
  if (!(await page.getByLabel('New goal name').isVisible())) {
    await openGoalsFromRhythm(page)
  }
  await page.getByLabel('New goal name').fill(name)
  await page.getByLabel('New goal cadence days').fill(String(cadenceDays))
  await page.getByLabel('New goal matching terms').fill(terms)
  await page.getByRole('button', { name: 'Add goal', exact: true }).click()
  await expect(page.getByLabel(`Goal name: ${name}`)).toBeVisible()
}

async function navigateTo(page: import('@playwright/test').Page, view: 'Goals' | 'Today') {
  const viewButton = primaryNavigation(page).getByRole('button', { name: view, exact: true })
  const openNavigationButton = page.getByRole('button', { name: 'Open navigation' })
  if (await openNavigationButton.isVisible()) await openNavigationButton.click()
  await viewButton.click()
}

function addDays(date: string, days: number) {
  const parsed = new Date(`${date}T12:00:00`)
  parsed.setDate(parsed.getDate() + days)
  const year = parsed.getFullYear()
  const month = String(parsed.getMonth() + 1).padStart(2, '0')
  const day = String(parsed.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

async function unrelatedGoalScans(page: import('@playwright/test').Page) {
  return page.evaluate(() => (window as Window & { unrelatedGoalScans?: number }).unrelatedGoalScans ?? -1)
}

async function resetActiveScrollTop(page: import('@playwright/test').Page) {
  await page.evaluate(() => {
    const workspace = document.querySelector<HTMLElement>('.workspace')
    if (workspace && workspace.scrollHeight > workspace.clientHeight) {
      workspace.scrollTop = 0
      return
    }
    window.scrollTo({ top: 0 })
  })
}

async function goalCardCenterOffset(page: import('@playwright/test').Page, goalName: string) {
  return page.evaluate((name) => {
    const workspace = document.querySelector<HTMLElement>('.workspace')
    const card = [...document.querySelectorAll<HTMLElement>('.goal-card')].find((candidate) =>
      candidate.querySelector<HTMLElement>('.goal-name-input')?.textContent === name,
    )
    if (!workspace || !card) return null
    const workspaceScrolls = workspace.scrollHeight > workspace.clientHeight
    const workspaceRect = workspace.getBoundingClientRect()
    const containerTop = workspaceScrolls ? workspaceRect.top : 0
    const containerHeight = workspaceScrolls ? workspaceRect.height : window.innerHeight
    const cardRect = card.getBoundingClientRect()
    const cardCenter = cardRect.top + cardRect.height / 2
    return Math.abs(Math.round(cardCenter - (containerTop + containerHeight / 2)))
  }, goalName)
}

async function goalRhythmPaneGap(page: import('@playwright/test').Page) {
  return page.evaluate(() => {
    const timeline = document.querySelector<HTMLElement>('.goal-history-scroll')
    const names = document.querySelector<HTMLElement>('.goal-history-name-pane')
    if (!timeline || !names) return null
    return Math.abs(Math.round(names.getBoundingClientRect().left - timeline.getBoundingClientRect().left))
  })
}

async function goalRhythmScrollTopDifference(page: import('@playwright/test').Page) {
  return page.evaluate(() => {
    const dayRow = document.querySelector<HTMLElement>('.goal-history-day-row')
    const nameRow = document.querySelector<HTMLElement>('.goal-history-name')
    if (!dayRow || !nameRow) return null
    return Math.round(dayRow.getBoundingClientRect().top - nameRow.getBoundingClientRect().top)
  })
}

async function goalRhythmRowIsFullyVisible(page: import('@playwright/test').Page, goalName: string) {
  return page.evaluate((name) => {
    const viewport = document.querySelector<HTMLElement>('.goal-history-scroll')
    const row = [...document.querySelectorAll<HTMLElement>('.goal-history-name')].find((candidate) =>
      candidate.textContent?.includes(name),
    )
    if (!viewport || !row) return null
    const viewportRect = viewport.getBoundingClientRect()
    const rowRect = row.getBoundingClientRect()
    return rowRect.top >= viewportRect.top + 30 && rowRect.bottom <= viewportRect.bottom
  }, goalName)
}

async function scrollGoalRhythmAwayFromRow(page: import('@playwright/test').Page, goalName: string) {
  await page.evaluate((name) => {
    const viewport = document.querySelector<HTMLElement>('.goal-history-scroll')
    const row = [...document.querySelectorAll<HTMLElement>('.goal-history-name')].find((candidate) =>
      candidate.textContent?.includes(name),
    )
    if (!viewport || !row) throw new Error(`Could not find Goal Rhythm row for ${name}`)

    const rowTop = viewport.scrollTop + row.getBoundingClientRect().top - viewport.getBoundingClientRect().top
    const maxTop = Math.max(0, viewport.scrollHeight - viewport.clientHeight)
    viewport.scrollTop = rowTop < maxTop / 2 ? maxTop : 0
  }, goalName)
}

async function goalRhythmRowCenterOffset(page: import('@playwright/test').Page, goalName: string) {
  return page.evaluate((name) => {
    const viewport = document.querySelector<HTMLElement>('.goal-history-scroll')
    const row = [...document.querySelectorAll<HTMLElement>('.goal-history-name')].find((candidate) =>
      candidate.textContent?.includes(name),
    )
    if (!viewport || !row) return null
    const viewportRect = viewport.getBoundingClientRect()
    const rowRect = row.getBoundingClientRect()
    const contentTop = viewportRect.top + 30
    const contentHeight = viewportRect.height - 30
    // A completed goal can now be the first row, where centering would require
    // scrolling past the top edge. Expect the nearest reachable position.
    const centeredTop = viewport.scrollTop + rowRect.top + rowRect.height / 2 - (contentTop + contentHeight / 2)
    const targetTop = Math.max(0, Math.min(viewport.scrollHeight - viewport.clientHeight, centeredTop))
    return Math.abs(Math.round(viewport.scrollTop - targetTop))
  }, goalName)
}

async function goalHighlightAnimationStarts(page: import('@playwright/test').Page) {
  return page.evaluate(() => (
    window as Window & { goalHighlightAnimationStarts?: number }
  ).goalHighlightAnimationStarts ?? 0)
}

async function goalHighlightAnimationEnds(page: import('@playwright/test').Page) {
  return page.evaluate(() => (
    window as Window & { goalHighlightAnimationEnds?: number }
  ).goalHighlightAnimationEnds ?? 0)
}

async function goalRevealEventOrder(page: import('@playwright/test').Page) {
  return page.evaluate(() => (
    window as Window & { goalRevealEventOrder?: string[] }
  ).goalRevealEventOrder ?? [])
}

// Seek the running highlight animation into its fade instead of sleeping, so a
// loaded machine cannot sample it before the fade starts or after it ends.
async function goalRevealHighlightOpacityPartWayThroughFade(locator: import('@playwright/test').Locator) {
  return locator.evaluate((element) => {
    const animation = element.getAnimations({ subtree: true })
      .find((candidate) => (candidate as CSSAnimation).animationName === 'goal-reveal-highlight-fade')
    if (!animation) throw new Error('Expected the goal reveal highlight animation to be running')
    animation.currentTime = 1200
    return Number(getComputedStyle(element, '::after').opacity)
  })
}

test('goal stats survive navigation and their copied link opens the modal from a task', async ({ page }) => {
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: async (value: string) => { (window as any).__copiedStatsLink = value } },
    })
  })
  await openGoalsFromRhythm(page)
  await page.getByRole('button', { name: 'Stats', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Goal statistics' })
  await dialog.getByRole('heading', { name: 'Goal stats', exact: true }).click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Copy link', exact: true }).click()
  await expect(page.getByRole('status').filter({ hasText: 'Link copied' })).toBeVisible()
  const link = await page.evaluate(() => (window as any).__copiedStatsLink as string)
  expect(link).toBe('balance://goals/stats')

  await page.keyboard.press('Alt+T')
  await expect(dialog).toHaveCount(0)
  await page.keyboard.press('Alt+G')
  await expect(dialog).toBeVisible()
  await dialog.getByRole('button', { name: 'Close', exact: true }).click()
  await page.keyboard.press('Alt+T')
  await page.keyboard.press('Alt+G')
  await expect(dialog).toHaveCount(0)

  await page.evaluate((url) => {
    const key = 'balance.appState.v1'
    const state = JSON.parse(localStorage.getItem(key)!)
    state.plans = [{
      id: 'stats-link-plan', date: state.activePlanDate, title: 'Synthetic day',
      dailyReminder: '', generatedFromTemplateId: null, createdAt: new Date().toISOString(),
      items: [
        { id: 'stats-link-plain', text: url, html: url, done: false, children: [], time: '', endTime: '' },
        { id: 'stats-link-rich', text: 'Review stats', html: `<a href="${url}">Review stats</a>`, done: false, children: [], time: '', endTime: '' },
      ],
    }]
    localStorage.setItem(key, JSON.stringify(state))
  }, link)
  await page.reload()
  await page.keyboard.press('Alt+T')
  await page.locator('[data-internal-link-kind="goalStats"]').first().click()
  await expect(dialog).toBeVisible()
  await dialog.getByRole('button', { name: 'Close', exact: true }).click()
  await page.keyboard.press('Alt+T')
  await page.getByRole('link', { name: 'Review stats', exact: true }).click()
  await expect(dialog).toBeVisible()
})

test('goals page copies every goal as a bulleted note list', async ({ page }, info) => {
  test.skip(info.project.name === 'mobile', 'desktop keyboard paste')
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin: playwrightOrigin })
  await createGoal(page, 'Exercise', 3, 'lift, swim')
  await page.locator('.goal-search-input').fill('nothing matches')

  await page.getByRole('button', { name: 'Copy', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Copied', exact: true })).toBeVisible()
  const text = await page.evaluate(() => navigator.clipboard.readText())
  expect(text.split('\n')).toHaveLength(2)
  expect(text).toContain('- Exercise: every 3 days · due in 2 days · never done · since ')
  expect(text).toContain('matches lift, swim')

  await openView(page, 'Notes')
  await page.getByRole('button', { name: '+ New note' }).click()
  await page.locator('[data-note-text-input]').first().click()
  await page.keyboard.press('ControlOrMeta+V')
  await expect.poll(async () => (await page.evaluate(() => JSON.parse(localStorage.getItem('balance.appState.v1')!)))
    .notes.at(-1).items.map((item: { kind: string; html: string }) => [item.kind, item.html.startsWith('<b>') || item.html.startsWith('<strong>')]))
    .toEqual([['bullet', true], ['bullet', true]])
})
