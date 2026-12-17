import { expect, test, type Locator, type Page } from '@playwright/test'
import { generateDay, hidePrimaryNavigation, openView, showPrimaryNavigation, skipCalendarCheck } from '../helpers/navigation'

test.beforeEach(({ page }) => skipCalendarCheck(page))

test.use({ timezoneId: 'America/Vancouver' })


async function addProject(page: Page, name: string) {
  await page.getByRole('textbox', { name: 'New project name' }).fill(name)
  await page.getByRole('button', { name: 'Add', exact: true }).click()
}

// The open project's tasks, in order, without its name.
const taskInputs = (details: Locator) => details.locator('.project-tasks').getByRole('textbox', { name: 'Plan item', exact: true })

async function addTask(details: Locator, text: string) {
  await details.getByRole('button', { name: '+ Add item' }).click()
  await taskInputs(details).last().fill(text)
}

async function readState(page: Page) {
  return page.evaluate(async () => {
    const path = '/src/lib/store.ts'
    const { plannerStore } = await import(/* @vite-ignore */ path)
    let state: any
    plannerStore.subscribe((value: any) => { state = value })()
    return structuredClone({ projects: state.projects, projectHistoryNotes: state.projectHistoryNotes, operation: state.operations.at(-1) })
  })
}

test('active projects lead the list and sidebar and stay picked until stopped', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-09-09T13:00:00Z'))
  await page.goto('/')
  await openView(page, 'Projects')
  await addProject(page, 'Synthetic second')
  await addProject(page, 'Synthetic first')
  const names = page.locator('.project-card .project-name')
  await expect(names).toHaveText(['Synthetic first', 'Synthetic second'])

  await page.locator('.project-card', { hasText: 'Synthetic second' }).click()
  const details = page.getByRole('dialog', { name: 'Synthetic second details', exact: true })
  await details.getByRole('button', { name: 'Mark active', exact: true }).click()
  await expect(details).toHaveCount(0)
  const { projects, operation } = await readState(page)
  expect(projects.find((project: any) => project.name === 'Synthetic second').activeSelection.start).toBe('2026-09-09T13:00:00.000Z')
  expect(operation.type).toBe('apply_entity_changes')
  expect(operation.payload.action).toBe('set_project_active')

  await expect(names).toHaveText(['Synthetic second', 'Synthetic first'])
  await expect(page.locator('.project-card.active')).toHaveText(/Synthetic second\s*Started/)
  const preview = page.locator('.sidebar-active-projects button')
  await expect(preview).toHaveText('Synthetic second')

  const workspace = page.locator('.workspace')
  await openView(page, 'Today')
  await showPrimaryNavigation(page)
  await preview.click()
  await expect(details).toBeVisible()
  await expect(workspace).toHaveAttribute('data-balance-link', 'balance://page/today')
  const menu = page.getByRole('button', { name: 'Open navigation', exact: true })
  if (await menu.isVisible()) await expect(menu).toHaveAttribute('aria-expanded', 'false')
  await addTask(details, 'Synthetic project detail')
  await page.keyboard.press('Escape')
  await expect(details).toHaveCount(0)
  await expect(workspace).toHaveAttribute('data-balance-link', 'balance://page/today')

  await openView(page, 'Notes')
  await showPrimaryNavigation(page)
  await preview.click()
  await expect(taskInputs(details)).toHaveText(['Synthetic project detail'])
  await details.getByRole('button', { name: 'Close', exact: true }).click()
  await expect(workspace).toHaveAttribute('data-balance-link', 'balance://page/notes')

  await page.clock.setFixedTime(new Date('2026-09-16T20:31:00Z'))
  await page.reload()
  await openView(page, 'Projects')
  await expect(page.locator('.project-card.active')).toContainText('Synthetic second')
  await page.locator('.project-card.active').click()
  await details.getByRole('button', { name: 'Stop', exact: true }).click()
  await expect(page.locator('.project-card.active')).toHaveCount(0)
  const stopped = (await readState(page)).projects.find((project: any) => project.name === 'Synthetic second')
  expect(stopped.activePeriods[0]).toMatchObject({ start: '2026-09-09T13:00:00.000Z', end: '2026-09-16T20:31:00.000Z', outcome: 'stopped' })
})

test('completed and archived projects move to dated sections and support undo, restore and deletion', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-09-08T19:00:00Z'))
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  await page.keyboard.press('Alt+p')
  await addProject(page, 'Synthetic garden')
  await addProject(page, 'Synthetic shed')
  const open = page.locator('section[aria-labelledby="open-projects-title"]')
  const completed = page.locator('section[aria-labelledby="completed-projects-title"]')
  const archived = page.locator('section[aria-labelledby="archived-projects-title"]')

  await page.locator('.project-card', { hasText: 'Synthetic garden' }).click()
  const details = page.getByRole('dialog', { name: 'Synthetic garden details', exact: true })
  await addTask(details, 'Native plants')
  await details.getByRole('button', { name: 'Mark active', exact: true }).click()
  await expect(details).toHaveCount(0)
  await expect(page.locator('#active-projects-title')).toHaveText('Active 1')
  await expect(open.locator('.project-card')).toHaveText(['Synthetic shed'])
  await page.locator('.project-card', { hasText: 'Synthetic garden' }).click()
  await details.getByRole('button', { name: 'Complete', exact: true }).click()
  await expect(details).toHaveCount(0)
  await expect(completed.locator('.project-card')).toHaveText(/Synthetic garden:\s*Native plants\s*Sep 8/)
  await expect(open.locator('.project-card')).toHaveText(['Synthetic shed'])
  await expect(page.locator('.sidebar-active-projects')).toHaveCount(0)
  const afterComplete = (await readState(page)).projects.find((project: any) => project.name === 'Synthetic garden')
  expect(afterComplete.activeSelection).toBeUndefined()
  expect(afterComplete.activePeriods[0]).toMatchObject({ start: '2026-09-08T19:00:00.000Z', end: afterComplete.completedAt, outcome: 'completed' })
  expect(afterComplete.items.map((item: any) => item.text)).toEqual(['Native plants'])

  await page.evaluate(async () => {
    const path = '/src/lib/store.ts'
    const { plannerStore } = await import(/* @vite-ignore */ path)
    await plannerStore.undo()
  })
  await expect(completed).toHaveCount(0)
  await expect(page.locator('.project-card.active')).toHaveText(/Synthetic garden/)

  await page.locator('.project-card', { hasText: 'Synthetic garden' }).click()
  await details.getByRole('button', { name: 'Archive', exact: true }).click()
  await expect(details).toHaveCount(0)
  await expect(archived.locator('.project-card')).toHaveText(/Synthetic garden:\s*Native plants\s*Sep 8/)
  const afterArchive = (await readState(page)).projects.find((project: any) => project.name === 'Synthetic garden')
  expect(afterArchive.activePeriods[0]).toMatchObject({ end: afterArchive.archivedAt, outcome: 'archived' })
  await page.reload()
  await openView(page, 'Projects')
  await expect(archived.locator('.project-card')).toHaveText(/Synthetic garden/)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)

  await archived.locator('.project-card').click()
  await details.getByRole('button', { name: 'Restore', exact: true }).click()
  await expect(details).toHaveCount(0)
  await expect(open.locator('.project-card')).toHaveText(['Synthetic shed', /^\s*Synthetic garden:\s*Native plants\s*$/])
  await open.locator('.project-card', { hasText: 'Synthetic garden' }).click()
  await details.getByRole('button', { name: 'Mark active', exact: true }).click()
  await expect(details).toHaveCount(0)
  await page.locator('.project-card', { hasText: 'Synthetic garden' }).click()
  await details.getByRole('button', { name: 'Stop', exact: true }).click()
  await expect(details).toHaveCount(0)
  await open.locator('.project-card', { hasText: 'Synthetic garden' }).click()
  await details.getByRole('button', { name: 'Complete', exact: true }).click()
  await expect(details).toHaveCount(0)
  await completed.locator('.project-card').click()
  await details.getByRole('button', { name: 'Reopen', exact: true }).click()
  await expect(details).toHaveCount(0)
  await open.locator('.project-card', { hasText: 'Synthetic garden' }).click()
  await details.getByRole('button', { name: 'Complete', exact: true }).click()
  await expect(details).toHaveCount(0)
  await completed.locator('.project-card').click()
  await details.getByRole('button', { name: 'Archive', exact: true }).click()
  await expect(details).toHaveCount(0)
  await archived.locator('.project-card').click()
  page.once('dialog', (dialog) => dialog.dismiss())
  await details.getByRole('button', { name: 'Delete forever', exact: true }).click()
  await expect(details).toBeVisible()
  page.once('dialog', (dialog) => dialog.accept())
  await details.getByRole('button', { name: 'Delete forever', exact: true }).click()
  await expect(details).toHaveCount(0)
  await expect(archived).toHaveCount(0)
  expect((await readState(page)).projects.map((project: any) => project.name)).toEqual(['Synthetic shed'])
})

test('project history records fixed stretches that open their project, and backfills', async ({ page }) => {
  // Noon on Tuesday, Sep 8 in Vancouver.
  await page.clock.setFixedTime(new Date('2026-09-08T19:00:00Z'))
  await page.goto('/')
  await openView(page, 'Projects')
  await addProject(page, 'Synthetic garden')
  await addProject(page, 'Synthetic shed')
  await page.locator('.project-card', { hasText: 'Synthetic garden' }).click()
  const details = page.getByRole('dialog', { name: 'Synthetic garden details', exact: true })
  await details.getByRole('button', { name: 'Mark active', exact: true }).click()

  await page.getByRole('button', { name: 'History', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'History', exact: true })).toBeVisible()
  const rows = page.locator('.project-history li')
  const headings = page.locator('.project-history h3')
  await expect(rows).toHaveText([/Synthetic garden\s*Started.*Active/])
  await expect(headings).toHaveText(['tues september 8', 'backstory'])

  await page.getByRole('button', { name: 'Add', exact: true }).click()
  const editor = page.getByRole('dialog', { name: 'Add active stretch', exact: true })
  await editor.getByRole('group', { name: 'Project' }).getByRole('button', { name: 'Synthetic shed' }).click()
  await editor.getByLabel('From').fill('2026-08-01')
  await editor.getByLabel('To').fill('2026-08-03')
  await editor.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(editor).toHaveCount(0)
  await expect(rows).toHaveText([/Synthetic garden\s*Started.*Active/, /Synthetic shed\s*Started.*Ended/])
  await expect(headings).toHaveText(['tues september 8', 'sat august 1', 'backstory'])

  const shed = (await readState(page)).projects.find((project: any) => project.name === 'Synthetic shed')
  expect(shed.activePeriods[0].end).toBe('2026-08-04T14:00:00.000Z')

  await page.reload()
  await openView(page, 'Projects')
  await page.getByRole('button', { name: 'History', exact: true }).click()
  await expect(rows).toHaveText([/Synthetic garden\s*Started.*Active/, /Synthetic shed\s*Started.*Ended/])

  // Entries open their project rather than editing the stretch.
  await rows.filter({ hasText: 'Synthetic shed' }).getByRole('button').click()
  const shedDetails = page.getByRole('dialog', { name: 'Synthetic shed details', exact: true })
  await expect(shedDetails).toBeVisible()
  await expect(page.getByRole('dialog', { name: /active stretch/ })).toHaveCount(0)
  await shedDetails.getByRole('button', { name: 'Close' }).click()
  await expect(shedDetails).toHaveCount(0)
  await rows.filter({ hasText: 'Synthetic garden' }).getByRole('button').click()
  await expect(details).toBeVisible()
  await details.getByRole('button', { name: 'Close' }).click()

  await page.getByRole('button', { name: 'Back', exact: true }).click()
  await expect(page.locator('.project-card.active')).toHaveText(/Synthetic garden\s*Started/)
})

test('Project History is its own page under Projects, like List History', async ({ page }) => {
  // Noon on Tuesday, Sep 8 in Vancouver.
  await page.clock.setFixedTime(new Date('2026-09-08T19:00:00Z'))
  await page.goto('/')
  const projectHistory = page.getByRole('navigation', { name: 'Primary' }).getByRole('button', { name: 'Project History', exact: true })
  const heading = page.getByRole('heading', { name: 'History', exact: true })
  await openView(page, 'Projects')
  await addProject(page, 'Synthetic garden')
  await expect(projectHistory).toHaveCount(0)

  await page.getByRole('button', { name: 'History', exact: true }).click()
  await expect(heading).toBeVisible()
  await showPrimaryNavigation(page)
  await expect(projectHistory).toHaveClass(/nav-child/)
  await expect(projectHistory).toHaveClass(/active/)
  // The app resumes on History after a restart.
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('balance:workspaceViewState')!).view)).toBe('projectHistory')

  // Undoing a stretch edit stays on History.
  await hidePrimaryNavigation(page)
  await page.getByRole('button', { name: 'Add', exact: true }).click()
  const editor = page.getByRole('dialog', { name: 'Add active stretch', exact: true })
  await editor.getByRole('group', { name: 'Project' }).getByRole('button', { name: 'Synthetic garden' }).click()
  await editor.getByLabel('From').fill('2026-08-01')
  await editor.getByLabel('To').fill('2026-08-03')
  await editor.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.locator('.project-history li')).toHaveCount(1)
  await page.keyboard.press('ControlOrMeta+z')
  await expect(page.locator('.project-history li')).toHaveCount(0)
  await expect(heading).toBeVisible()

  await openView(page, 'Notes')
  await showPrimaryNavigation(page)
  await expect(projectHistory).not.toHaveClass(/active/)
  await openView(page, 'Project History')
  await expect(heading).toBeVisible()

  await page.getByRole('button', { name: 'Back', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Projects', exact: true })).toBeVisible()
  await expect(projectHistory).toHaveCount(0)

  await page.getByRole('button', { name: 'History', exact: true }).click()
  await openView(page, 'Projects')
  await expect(page.getByRole('heading', { name: 'Projects', exact: true })).toBeVisible()
  await expect(projectHistory).toHaveCount(0)
})

test('project history keeps writing for each period and a backstory', async ({ page }) => {
  // Noon on Tuesday, Sep 8 in Vancouver.
  await page.clock.setFixedTime(new Date('2026-09-08T19:00:00Z'))
  await page.goto('/')
  await openView(page, 'Projects')
  await addProject(page, 'Synthetic garden')
  await page.locator('.project-card', { hasText: 'Synthetic garden' }).click()
  const details = page.getByRole('dialog', { name: 'Synthetic garden details', exact: true })
  await details.getByRole('button', { name: 'Mark active', exact: true }).click()
  await page.clock.setFixedTime(new Date('2026-09-08T20:00:00Z'))
  await page.locator('.project-card.active').click()
  await details.getByRole('button', { name: 'Stop', exact: true }).click()
  await page.getByRole('button', { name: 'History', exact: true }).click()

  const period = page.getByRole('region', { name: 'tues september 8', exact: true })
  const backstory = page.getByRole('region', { name: 'backstory', exact: true })
  await expect(period.locator('li')).toHaveText([/Synthetic garden\s*Started.*Stopped/])
  await period.getByRole('button', { name: 'Start writing…' }).click()
  await page.keyboard.type('Synthetic period notes')
  await backstory.getByRole('button', { name: 'Start writing…' }).click()
  await page.keyboard.type('# Synthetic chapter')
  await page.keyboard.press('Enter')
  await page.keyboard.type('Synthetic backstory')
  await expect(backstory.locator('.note-heading')).toHaveText('Synthetic chapter')

  await page.reload()
  await openView(page, 'Projects')
  await page.getByRole('button', { name: 'History', exact: true }).click()
  await expect(period.locator('.note-editor-host')).toHaveText('Synthetic period notes')
  await expect(backstory.locator('.note-editor-host')).toContainText(['Synthetic chapter'])
  await expect(backstory.locator('.note-editor-host')).toContainText(['Synthetic backstory'])
  // History writing stays out of Notes.
  const notes = await page.evaluate(() => JSON.parse(localStorage.getItem('balance.appState.v1')!).notes)
  expect(notes).toHaveLength(0)

  // Writing outlives its stretches.
  await page.evaluate(() => {
    const key = 'balance.appState.v1'
    const state = JSON.parse(localStorage.getItem(key)!)
    state.projects = []
    localStorage.setItem(key, JSON.stringify(state))
  })
  await page.reload()
  await openView(page, 'Projects')
  await page.getByRole('button', { name: 'History', exact: true }).click()
  await expect(period.locator('li')).toHaveCount(0)
  await expect(period.locator('.note-editor-host')).toHaveText('Synthetic period notes')
})

test('retired check-ins complete projects that reached 100% and are then removed', async ({ page }) => {
  await page.goto('/')
  await openView(page, 'Projects')
  await addProject(page, 'Synthetic reopened')
  await addProject(page, 'Synthetic finished')
  // Seed the retired collection, as an older client would have left it.
  await page.evaluate(() => {
    const key = 'balance.appState.v1'
    const state = JSON.parse(localStorage.getItem(key)!)
    const [finished, reopened] = state.projects.map((project: any) => project.id)
    state.projectCheckIns = [
      { id: 'c1', projectId: finished, progress: 100, heart: 50, createdAt: '2026-09-01T10:00:00.000Z' },
      { id: 'c2', projectId: reopened, progress: 100, heart: 50, createdAt: '2026-09-01T10:00:00.000Z' },
      { id: 'c3', projectId: reopened, progress: 60, heart: 50, createdAt: '2026-09-02T10:00:00.000Z' },
    ]
    localStorage.setItem(key, JSON.stringify(state))
  })
  await page.reload()
  await openView(page, 'Projects')
  await expect(page.locator('section[aria-labelledby="completed-projects-title"] .project-card')).toHaveText(/Synthetic finished/)
  const persisted = await page.evaluate(() => JSON.parse(localStorage.getItem('balance.appState.v1')!))
  expect(persisted.projectCheckIns).toEqual([])
  expect(persisted.projects.map((project: any) => [project.name, project.completedAt])).toEqual([
    ['Synthetic finished', '2026-09-01T10:00:00.000Z'],
    ['Synthetic reopened', undefined],
  ])
})

for (const destination of ['page', 'project'] as const) {
  test(`pasting a ${destination} link over selected template text preserves the label`, async ({ page }) => {
    await page.goto('/')
    await page.evaluate(() => localStorage.clear())
    await page.reload()
    await openView(page, 'Projects')
    await addProject(page, 'Synthetic garden')
    const projectId = await page.evaluate(() => JSON.parse(localStorage.getItem('balance.appState.v1')!).projects[0].id)
    const url = destination === 'page' ? 'balance://projects' : `balance://projects/${projectId}`
    await openView(page, 'Lists')
    await page.getByRole('button', { name: '+ New list', exact: true }).click()
    const editor = page.locator('[data-list-template-text-input]').first()
    await editor.fill('Review my projects today')
    await editor.evaluate((element, link) => {
      element.focus()
      const range = document.createRange()
      range.setStart(element.firstChild!, 7)
      range.setEnd(element.firstChild!, 18)
      const selection = document.getSelection()!
      selection.removeAllRanges()
      selection.addRange(range)
      const clipboard = new DataTransfer()
      clipboard.setData('text/plain', link)
      element.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: clipboard }))
    }, url)
    await editor.blur()
    await expect(editor).toHaveText('Review my projects today')
    await expect(editor.getByRole('link', { name: 'my projects' })).toHaveAttribute('href', url)
    await page.reload()
    await openView(page, 'Lists')
    await expect(editor).toHaveText('Review my projects today')
    const link = editor.getByRole('link', { name: 'my projects' })
    await expect(link).toHaveAttribute('href', url)
    await link.click()
    await expect(page.getByRole('heading', { name: 'Projects', exact: true })).toBeVisible()
    if (destination === 'project') await expect(page.getByRole('dialog', { name: 'Synthetic garden details', exact: true })).toBeVisible()
  })
}

test('open projects are ordered by their last edit and open on a tap', async ({ page }) => {
  await page.goto('/')
  await openView(page, 'Projects')
  for (const name of ['Third project', 'Second project', 'First project']) await addProject(page, name)
  const cards = page.locator('.project-list .project-card')
  const names = cards.locator('.project-name')
  await expect(names).toHaveText(['First project', 'Second project', 'Third project'])
  await page.evaluate(async () => {
    const path = '/src/lib/store.ts'
    const { plannerStore } = await import(/* @vite-ignore */ path)
    let projects: any[] = []
    plannerStore.subscribe((state: any) => { projects = state.projects })()
    const { id } = projects.find((project) => project.name === 'Third project')
    plannerStore.projectTasks.patchPlanItem(id, id, { text: 'Third project edited', html: 'Third project edited' })
  })
  await expect(names).toHaveText(['Third project edited', 'First project', 'Second project'])
  await page.reload()
  await openView(page, 'Projects')
  await expect(names).toHaveText(['Third project edited', 'First project', 'Second project'])

  await cards.nth(1).click()
  await expect(page.getByRole('dialog', { name: 'First project details', exact: true })).toBeVisible()
  await page.keyboard.press('Escape')
  await cards.first().focus()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('dialog', { name: 'Third project edited details', exact: true })).toBeVisible()
})

test('a new project joins the top of Open, stays there through a reload, and undo removes it', async ({ page }) => {
  await page.goto('/')
  await openView(page, 'Projects')
  await addProject(page, 'Synthetic older')
  await addProject(page, 'Synthetic newer')
  const names = page.locator('.project-list .project-card .project-name')
  await expect(names).toHaveText(['Synthetic newer', 'Synthetic older'])
  await page.reload()
  await openView(page, 'Projects')
  await expect(names).toHaveText(['Synthetic newer', 'Synthetic older'])
  await addProject(page, 'Synthetic newest')
  await expect(names).toHaveText(['Synthetic newest', 'Synthetic newer', 'Synthetic older'])
  await page.evaluate(async () => {
    const path = '/src/lib/store.ts'
    const { plannerStore } = await import(/* @vite-ignore */ path)
    await plannerStore.undo()
  })
  await expect(names).toHaveText(['Synthetic newer', 'Synthetic older'])
})

test('a project\'s color is picked in its details, survives a reload, and undoes', async ({ page }) => {
  await page.goto('/')
  await openView(page, 'Projects')
  await addProject(page, 'Synthetic colored')
  const card = page.locator('.project-card', { hasText: 'Synthetic colored' })
  const details = page.getByRole('dialog', { name: 'Synthetic colored details', exact: true })
  const swatch = (color: string) => details.getByRole('group', { name: 'Color' }).getByRole('button', { name: color })
  await card.click()
  await swatch('#3f9d54').click()
  await expect(swatch('#3f9d54')).toHaveAttribute('aria-pressed', 'true')
  await expect.poll(async () => (await readState(page)).projects[0].color).toBe('#3f9d54')

  await page.reload()
  await openView(page, 'Projects')
  await card.click()
  await expect(swatch('#3f9d54')).toHaveAttribute('aria-pressed', 'true')
  await swatch('#c2418a').click()
  await expect(swatch('#c2418a')).toHaveAttribute('aria-pressed', 'true')
  await page.evaluate(async () => {
    const path = '/src/lib/store.ts'
    const { plannerStore } = await import(/* @vite-ignore */ path)
    await plannerStore.undo()
  })
  await expect(swatch('#3f9d54')).toHaveAttribute('aria-pressed', 'true')
})

test('Projects restores edited details when returning within a minute', async ({ page }) => {
  const start = Date.parse('2026-09-09T19:00:00Z')
  await page.clock.setFixedTime(start)
  await page.goto('/')
  await openView(page, 'Projects')
  await addProject(page, 'Synthetic garden')
  const card = page.getByRole('button', { name: 'Synthetic garden', exact: true })
  const details = page.getByRole('dialog', { name: 'Synthetic garden details', exact: true })
  await card.click()
  await addTask(details, 'Plant native flowers')

  await openView(page, 'Notes')
  await expect(details).toHaveCount(0)
  await page.clock.setFixedTime(start + 59_000)
  await openView(page, 'Projects')
  await expect(details).toBeVisible()
  await expect(taskInputs(details)).toHaveText(['Plant native flowers'])

  await openView(page, 'Notes')
  await page.clock.setFixedTime(start + 119_000)
  await openView(page, 'Projects')
  await expect(details).toHaveCount(0)

  await page.locator('.project-card', { hasText: 'Synthetic garden' }).click()
  await details.getByRole('button', { name: 'Close', exact: true }).click()
  await openView(page, 'Notes')
  await openView(page, 'Projects')
  await expect(details).toHaveCount(0)
})

test('project details reopen where they were left, and undo there stays on the page', async ({ page }) => {
  await page.goto('/')
  await openView(page, 'Projects')
  await addProject(page, 'Synthetic place')
  await page.locator('.project-card', { hasText: 'Synthetic place' }).click()
  const details = page.getByRole('dialog', { name: 'Synthetic place details', exact: true })
  await details.getByRole('button', { name: 'Mark active', exact: true }).click()
  await expect(details).toHaveCount(0)

  const workspace = page.locator('.workspace')
  const preview = page.locator('.sidebar-active-projects button')
  await openView(page, 'Today')
  await showPrimaryNavigation(page)
  await preview.click()
  for (let index = 1; index <= 30; index += 1) await addTask(details, `Synthetic step ${index}`)
  const inputs = taskInputs(details)
  await inputs.nth(11).click()
  await inputs.nth(11).evaluate((input) => document.getSelection()!.collapse(input.firstChild, 3))
  const tasks = details.locator('.project-tasks')
  await tasks.evaluate((element) => { element.scrollTop = element.scrollHeight })
  const scrollTop = await tasks.evaluate((element) => element.scrollTop)
  expect(scrollTop).toBeGreaterThan(0)
  await page.evaluate(() => new Promise(requestAnimationFrame))
  await details.getByRole('button', { name: 'Close', exact: true }).click()
  await expect(details).toHaveCount(0)

  await showPrimaryNavigation(page)
  await preview.click()
  await expect(inputs.nth(11)).toBeFocused()
  expect(await page.evaluate(() => document.getSelection()?.focusOffset)).toBe(3)
  await expect.poll(() => tasks.evaluate((element) => element.scrollTop)).toBeCloseTo(scrollTop, -1)

  // The change is already in view, so undoing it keeps Today behind the details.
  await page.keyboard.type('X')
  await expect(inputs.nth(11)).toHaveText('SynXthetic step 12')
  await page.keyboard.press('ControlOrMeta+z')
  await expect(inputs.nth(11)).toHaveText('Synthetic step 12')
  await expect(details).toBeVisible()
  await expect(workspace).toHaveAttribute('data-balance-link', 'balance://page/today')
})

test('the tap that opens a project cannot also press a control in its details', async ({ page }) => {
  await page.goto('/')
  await openView(page, 'Projects')
  await addProject(page, 'Synthetic project')
  await page.locator('.project-card', { hasText: 'Synthetic project' }).click()
  const details = page.getByRole('dialog', { name: 'Synthetic project details', exact: true })
  const markActive = details.getByRole('button', { name: 'Mark active', exact: true })
  // Touch WebViews hit-test the opening tap's click after the details appear under the finger.
  await markActive.evaluate((button) => {
    const { x, y, width, height } = button.getBoundingClientRect()
    button.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1, clientX: x + width / 2, clientY: y + height / 2 }))
  })
  await expect(markActive).toBeVisible()
  await markActive.click()
  await expect(details).toBeHidden()
  await expect(page.locator('.project-card.active')).toContainText('Synthetic project')
})

async function pasteLinkOverText(editor: import('@playwright/test').Locator, link: string, start: number, end: number) {
  await editor.evaluate((element, selection) => {
    const range = document.createRange()
    range.setStart(element.firstChild!, selection.start)
    range.setEnd(element.firstChild!, selection.end)
    const browserSelection = document.getSelection()
    browserSelection?.removeAllRanges()
    browserSelection?.addRange(range)
    const clipboard = new DataTransfer()
    clipboard.setData('text/plain', selection.link)
    element.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: clipboard }))
  }, { link, start, end })
}

test('pasting a link over selected project name text links it when creating and editing', async ({ page }) => {
  await page.goto('/')
  await openView(page, 'Projects')
  const newName = page.getByRole('textbox', { name: 'New project name' })
  await newName.fill('Synthetic garden plan')
  await pasteLinkOverText(newName, 'obsidian://open?vault=Garden', 10, 16)
  await newName.press('Enter')

  const heading = page.locator('.project-card .project-name')
  await expect(heading).toHaveText('Synthetic garden plan')
  await expect(heading.getByRole('link', { name: 'garden' })).toHaveAttribute('href', 'obsidian://open?vault=Garden')
  await expect(newName).toHaveText('')

  await page.locator('.project-card .project-dot').click()
  const editName = page.getByRole('textbox', { name: 'Project name', exact: true })
  await pasteLinkOverText(editName, 'https://example.com/plan', 0, 9)
  await expect(heading.getByRole('link', { name: 'Synthetic' })).toHaveAttribute('href', 'https://example.com/plan')
  await page.reload()
  await openView(page, 'Projects')
  await expect(heading.getByRole('link', { name: 'garden' })).toHaveAttribute('href', 'obsidian://open?vault=Garden')
  await expect(heading.getByRole('link', { name: 'Synthetic' })).toHaveAttribute('href', 'https://example.com/plan')
})

test('rapid adding keeps the cursor in place, and a project opens at the end of its name with Enter adding a task', async ({ page }) => {
  await page.goto('/')
  await openView(page, 'Projects')
  const newName = page.getByRole('textbox', { name: 'New project name' })
  await newName.fill('Synthetic one')
  await newName.press('Enter')
  await expect(newName).toBeFocused()
  await newName.pressSequentially('Synthetic two')
  await page.getByRole('button', { name: 'Add', exact: true }).click()
  await expect(newName).toBeFocused()
  await expect(newName).toHaveText('')
  await expect(page.locator('.project-card.highlighted')).toHaveText('Synthetic two')
  await expect(page.locator('#open-projects-title')).toHaveText('Open 2')

  await page.locator('.project-card', { hasText: 'Synthetic one' }).click()
  const details = page.getByRole('dialog', { name: /^Synthetic one.* details$/ })
  const editName = details.getByRole('textbox', { name: 'Project name', exact: true })
  await expect(editName).toBeFocused()
  await page.keyboard.type(' plan')
  await page.keyboard.press('Enter')
  await expect(taskInputs(details)).toHaveCount(1)
  await expect(taskInputs(details).first()).toBeFocused()
  await page.keyboard.type('Synthetic notes')
  await addTask(details, 'More')
  await expect(editName).toHaveText('Synthetic one plan')
  await page.keyboard.press('Escape')
  await expect(details).toHaveCount(0)
  await expect(page.locator('.project-card .project-name')).toHaveText(['Synthetic one plan:', 'Synthetic two'])
  await expect(page.locator('.project-card .project-tasks-preview')).toHaveText(['Synthetic notes…'])
  const { projects } = await readState(page)
  expect(projects.find((project: any) => project.name.startsWith('Synthetic one')).name).toBe('Synthetic one plan')
})

test('Mod+F searches projects, showing the first and matching tasks only while the search matches one', async ({ page }) => {
  await page.goto('/')
  await openView(page, 'Projects')
  await addProject(page, 'Synthetic find')
  const card = page.locator('.project-card', { hasText: 'Synthetic find' })
  await card.click()
  const details = page.getByRole('dialog')
  // Past the ellipsis on one line, and in a task the preview leaves out.
  await addTask(details, `${'filler words '.repeat(100)}orchid`)
  await addTask(details, 'Second line tulip')
  for (const task of ['Third line', 'Fourth line daisy', 'Fifth line']) await addTask(details, task)
  await page.keyboard.press('Escape')
  const description = card.locator('.project-tasks-preview')
  const preview = `${'filler words '.repeat(100)}orchid…`
  await expect(description).toHaveText(preview)
  const dotOffset = () => card.evaluate((element) => element.querySelector('.project-dot')!.getBoundingClientRect().top - element.getBoundingClientRect().top)
  const previewDotOffset = await dotOffset()

  await page.keyboard.press('ControlOrMeta+f')
  const search = page.getByRole('searchbox', { name: 'Search projects' })
  await expect(search).toBeFocused()
  await expect(page.getByLabel('Find text', { exact: true })).toHaveCount(0)
  for (const word of ['tulip', 'orchid']) {
    await page.keyboard.type(word)
    await expect(description).toContainText('Second line tulip')
    expect(await description.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true)
    expect(Math.abs(await dotOffset() - previewDotOffset)).toBeLessThanOrEqual(1)
    await page.keyboard.press('ControlOrMeta+f')
    await expect(search).toBeFocused()
  }

  // Tasks between and after the matches are left out.
  await search.fill('daisy')
  await expect(description).toHaveText(`${'filler words '.repeat(100)}orchid Second line tulip … Fourth line daisy …`)

  // A match on the name leaves the preview alone.
  await search.fill('Synthetic find')
  await expect(description).toHaveText(preview)
  await search.fill('')
  await expect(description).toHaveText(preview)
})

test('long project tasks truncate on the card and scroll within the project', async ({ page }) => {
  await page.goto('/')
  await openView(page, 'Projects')
  await addProject(page, 'Synthetic long')
  const card = page.locator('.project-card', { hasText: 'Synthetic long' })
  await card.click()
  const text = 'A very long first line with words '.repeat(300).trim()
  const details = page.getByRole('dialog')
  await addTask(details, text)
  await page.keyboard.press('Escape')
  const preview = card.locator('.project-tasks-preview')
  await expect(preview).toHaveText(text)
  expect(await preview.evaluate(element => element.scrollWidth > element.clientWidth)).toBe(true)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true)
  await card.click()
  await expect(taskInputs(details)).toHaveText(text)
  const fit = await details.evaluate(card => {
    const body = card.querySelector<HTMLElement>('.project-details')!
    const tasks = card.querySelector<HTMLElement>('.project-tasks')!
    return { bodyScrolls: body.scrollHeight > body.clientHeight, tasksScroll: tasks.scrollHeight > tasks.clientHeight }
  })
  expect(fit).toEqual({ bodyScrolls: false, tasksScroll: true })
})

test('a long task stays clear of the controls below it on a short screen', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 340 })
  await page.goto('/')
  await openView(page, 'Projects')
  await addProject(page, 'Synthetic short screen')
  await page.locator('.project-card', { hasText: 'Synthetic short screen' }).click()
  const details = page.getByRole('dialog')
  await addTask(details, 'Synthetic words for a long task. '.repeat(80))
  const gap = await details.evaluate(card =>
    card.querySelector('.project-actions')!.getBoundingClientRect().top - card.querySelector('.project-tasks')!.getBoundingClientRect().bottom)
  expect(gap).toBeGreaterThanOrEqual(0)
})

test('a project is one task tree: its tasks check, nest and stay under its name', async ({ page }) => {
  await page.goto('/')
  await openView(page, 'Projects')
  await addProject(page, 'Synthetic tree')
  await page.locator('.project-card', { hasText: 'Synthetic tree' }).click()
  const details = page.getByRole('dialog', { name: 'Synthetic tree details', exact: true })
  const name = details.getByRole('textbox', { name: 'Project name', exact: true })
  const inputs = taskInputs(details)
  const tree = async () => {
    const outline = (items: any[]): any[] => items.map((item) => [item.text, item.done, outline(item.children)])
    return outline((await readState(page)).projects[0].items)
  }
  await expect(name).toBeFocused()
  await page.keyboard.press('Enter')
  await page.keyboard.type('Seeds')
  // Enter in a task adds a line break on phones, as on Today.
  await addTask(details, 'Tomatoes')
  await page.keyboard.press('Tab')
  await expect.poll(tree).toEqual([['Seeds', false, [['Tomatoes', false, []]]]])

  // One level under the name is as far out as a task goes.
  await page.keyboard.press('Shift+Tab')
  await expect.poll(tree).toEqual([['Seeds', false, []], ['Tomatoes', false, []]])
  await page.keyboard.press('Shift+Tab')
  await expect(inputs).toHaveText(['Seeds', 'Tomatoes'])
  await expect.poll(tree).toEqual([['Seeds', false, []], ['Tomatoes', false, []]])
  await name.focus()
  await page.keyboard.press('Tab')
  await page.keyboard.press('Shift+Tab')
  await expect(name).toHaveText('Synthetic tree')

  // Moving, undoing and checking all work as on Today.
  await inputs.nth(1).focus()
  await page.keyboard.press('Alt+ArrowUp')
  await expect(inputs).toHaveText(['Tomatoes', 'Seeds'])
  await page.keyboard.press('ControlOrMeta+z')
  await expect(inputs).toHaveText(['Seeds', 'Tomatoes'])
  const checks = details.locator('.project-tasks').getByRole('checkbox')
  await checks.nth(1).click()
  await expect.poll(tree).toEqual([['Seeds', true, []], ['Tomatoes', false, []]])
  await checks.nth(2).click()
  await expect.poll(tree).toEqual([['Seeds', true, []], ['Tomatoes', true, []]])
  expect((await readState(page)).projects[0].completedAt).toBeUndefined()

  // Selecting everything and deleting leaves the name.
  await inputs.nth(0).focus()
  await page.keyboard.press('ControlOrMeta+Shift+a')
  await page.keyboard.press('ControlOrMeta+Shift+a')
  await page.keyboard.press('Delete')
  await expect(inputs).toHaveCount(0)
  await expect(name).toHaveText('Synthetic tree')
  await page.keyboard.press('ControlOrMeta+z')
  await expect(inputs).toHaveText(['Seeds', 'Tomatoes'])

  // Checking the name completes the project.
  await checks.nth(0).click()
  await expect(page.locator('section[aria-labelledby="completed-projects-title"] .project-card')).toHaveText(/Synthetic tree/)
  await checks.nth(0).click()
  await expect(page.locator('section[aria-labelledby="open-projects-title"] .project-card')).toHaveText(/Synthetic tree/)
})

test('Option+F follows a web link and Option+G follows a Balance link from project tasks', async ({ page }) => {
  await page.goto('/')
  await openView(page, 'Projects')
  await addProject(page, 'Synthetic links')
  await page.locator('.project-card', { hasText: 'Synthetic links' }).click()
  const details = page.getByRole('dialog', { name: 'Synthetic links details' })
  const webURL = 'https://example.com/project'
  await addTask(details, 'Project site')
  const webTask = taskInputs(details).first()
  await pasteLinkOverText(webTask, webURL, 0, 'Project site'.length)
  await expect(webTask.getByRole('link')).toHaveAttribute('href', webURL)

  await page.evaluate(() => {
    const openedURLs: string[] = []
    Object.assign(window, { openedURLs })
    window.open = url => {
      openedURLs.push(String(url))
      return null
    }
  })
  await webTask.press('Alt+f')
  await expect.poll(() => page.evaluate(() => (window as Window & { openedURLs?: string[] }).openedURLs))
    .toEqual([webURL])
  await expect(details).toBeVisible()

  await addTask(details, 'Open projects')
  const internalTask = taskInputs(details).last()
  await pasteLinkOverText(internalTask, 'balance://projects', 0, 'Open projects'.length)
  await expect(internalTask.getByRole('link')).toHaveAttribute('href', 'balance://projects')
  await internalTask.press('Alt+g')
  await expect(details).toBeHidden()
  await expect(page.getByRole('heading', { name: 'Projects', exact: true })).toBeVisible()
})

test('an old description opens as tasks, saved as tasks on the first edit', async ({ page }) => {
  await page.goto('/')
  await openView(page, 'Projects')
  await addProject(page, 'Synthetic old')
  await page.evaluate(() => {
    const saved = JSON.parse(localStorage.getItem('balance.appState.v1')!)
    delete saved.projects[0].items
    saved.projects[0].description = 'Plan\n\n- Seeds\n  - Tomatoes\n[x] See docs'
    saved.projects[0].descriptionHtml = 'Plan<br><br>- Seeds<br>  - Tomatoes<br>[x] See <a href="https://example.com/docs">docs</a>'
    localStorage.setItem('balance.appState.v1', JSON.stringify(saved))
  })
  await page.reload()
  await openView(page, 'Projects')
  await page.locator('.project-card', { hasText: 'Synthetic old' }).click()
  const details = page.getByRole('dialog', { name: 'Synthetic old details', exact: true })
  await expect(taskInputs(details)).toHaveText(['Plan', 'Seeds', 'Tomatoes', 'See docs'])
  await expect(details.locator('a[href="https://example.com/docs"]')).toHaveText('docs')
  expect((await readState(page)).projects[0].items).toBeUndefined()
  await details.locator('.project-tasks').getByRole('checkbox').nth(3).click()
  const saved = (await readState(page)).projects[0]
  expect(saved.description).toBe('')
  expect(saved.items.map((item: any) => [item.text, item.done])).toEqual([['Plan', false], ['Seeds', true], ['See docs', true]])
  expect(saved.items[1].children.map((item: any) => [item.text, item.done])).toEqual([['Tomatoes', true]])
})

test('undo in an unsaved project field undoes typing, and undoing an add leaves no unavailable notice', async ({ page }) => {
  await page.goto('/')
  await openView(page, 'Projects')
  const newName = page.getByRole('textbox', { name: 'New project name' })
  const names = page.locator('.project-card .project-name')
  await addProject(page, 'Synthetic kept')

  await newName.click()
  await newName.pressSequentially('Draft')
  await newName.press('ControlOrMeta+z')
  await expect(newName).not.toHaveText('Draft')
  await expect(names).toHaveText(['Synthetic kept'])
  await newName.press('ControlOrMeta+Shift+z')
  await expect(newName).toHaveText('Draft')

  // Adding records history, so undo right after Enter removes the project.
  await newName.press('Enter')
  await expect(names).toHaveText(['Draft', 'Synthetic kept'])
  await newName.press('ControlOrMeta+z')
  await expect(names).toHaveText(['Synthetic kept'])
  await expect(page.getByText('Project unavailable.')).toHaveCount(0)

  // Typing in a task is one undo step that leaves other projects alone.
  await page.locator('.project-card', { hasText: 'Synthetic kept' }).click()
  const details = page.getByRole('dialog')
  await addTask(details, '')
  const task = taskInputs(details)
  await task.click()
  await task.pressSequentially('Notes')
  await task.press('ControlOrMeta+z')
  await expect(task).toHaveText('')
  await expect(names).toHaveText(['Synthetic kept'])
  await expect(details).toBeVisible()

  // Closing with Escape keeps what was typed.
  await task.pressSequentially('One')
  await task.press('Escape')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  expect((await readState(page)).projects.find((project: any) => project.name === 'Synthetic kept').items[0].text).toBe('One')
})

test('generating a day with no current project opens the picker and preserves its writing', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-09-10T04:00:00Z'))
  await page.goto('/')
  await openView(page, 'Projects')
  for (const name of ['Synthetic next', 'Synthetic previous']) await addProject(page, name)
  const previous = page.getByRole('dialog', { name: 'Synthetic previous details', exact: true })
  await page.locator('.project-card', { hasText: 'Synthetic previous' }).click()
  await previous.getByRole('button', { name: 'Mark active', exact: true }).click()
  await page.clock.setFixedTime(new Date('2026-09-10T15:00:00Z'))
  await page.locator('.project-card.active').click()
  await previous.getByRole('button', { name: 'Complete', exact: true }).click()
  await openView(page, 'Today')
  await page.evaluate(async () => {
    const path = '/src/lib/store.ts'
    const { plannerStore } = await import(/* @vite-ignore */ path)
    plannerStore.setActivePlanDate('2026-09-10')
  })

  await generateDay(page)
  const pick = page.getByRole('dialog', { name: 'Pick projects', exact: true })
  await expect(pick.getByRole('button', { name: 'Pick', exact: true })).toBeDisabled()

  // The outgoing session's History writing is editable here.
  const outgoing = pick.getByRole('region', { name: 'wed september 9', exact: true })
  await expect(outgoing.getByRole('heading', { name: 'wed september 9', exact: true })).toBeVisible()
  await outgoing.locator('[contenteditable="true"], .note-empty-editor').first().click()
  await page.keyboard.type('Synthetic went well')
  await page.keyboard.press('Enter')
  await page.keyboard.type('/')
  await expect(outgoing.locator('.lexical-slash-menu')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(outgoing.locator('.lexical-slash-menu')).toBeHidden()
  await expect(pick).toBeVisible()
  await page.keyboard.press('Backspace')
  const upcoming = pick.getByRole('region', { name: 'thurs september 10', exact: true })
  await expect(upcoming.getByRole('heading', { name: 'thurs september 10', exact: true })).toBeVisible()
  await upcoming.locator('[contenteditable="true"], .note-empty-editor').first().click()
  await page.keyboard.type('Synthetic approach')
  const historyNoteText = async (id: string) => (await readState(page)).projectHistoryNotes.find((note: any) => note.id === id)?.items[0]?.text
  await expect.poll(() => historyNoteText('project-history-2026-09-09')).toBe('Synthetic went well')
  await expect.poll(() => historyNoteText('project-history-2026-09-10')).toBe('Synthetic approach')

  // Closing skips generating the day.
  await pick.getByRole('button', { name: 'Close', exact: true }).click()
  await expect(pick).toBeHidden()
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('balance.appState.v1')!).plans.length)).toBe(0)

  await generateDay(page)
  await pick.getByRole('button', { name: /^Synthetic next/ }).click()
  await pick.getByRole('textbox', { name: 'New project name' }).fill('Synthetic new')
  await pick.getByRole('button', { name: 'Add', exact: true }).click()
  await pick.getByRole('button', { name: 'Pick', exact: true }).click()
  await expect(pick).toBeHidden()

  const { projects } = await readState(page)
  const byName = Object.fromEntries(projects.map((project: any) => [project.name, project]))
  expect(byName['Synthetic previous'].activeSelection).toBeUndefined()
  expect(byName['Synthetic next'].activeSelection.start).toBe('2026-09-10T15:00:00.000Z')
  expect(byName['Synthetic new'].activeSelection.start).toBe('2026-09-10T15:00:00.000Z')
  await expect(page.getByRole('region', { name: 'Daily plan' })).toBeVisible()

  await openView(page, 'Projects')
  await page.getByRole('button', { name: 'History', exact: true }).click()
  await expect(page.getByRole('region', { name: 'wed september 9', exact: true })).toContainText('Synthetic went well')
  // The new stretch is filed with the writing about it.
  const newSession = page.getByRole('region', { name: 'thurs september 10', exact: true })
  await expect(newSession).toContainText('Synthetic approach')
  await expect(newSession.locator('li', { hasText: 'Synthetic next' })).toContainText('Active')
  await expect(newSession.locator('li', { hasText: 'Synthetic new' })).toContainText('Active')
  await openView(page, 'Today')

  // A later day still plans without another pick.
  await page.evaluate(async () => {
    const path = '/src/lib/store.ts'
    const { plannerStore } = await import(/* @vite-ignore */ path)
    plannerStore.setActivePlanDate('2026-09-13')
  })
  await generateDay(page)
  await expect(page.getByRole('region', { name: 'Daily plan' })).toBeVisible()
  await expect(pick).toBeHidden()
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('balance.appState.v1')!).plans.map((plan: any) => plan.date))).toContain('2026-09-13')
})

test('deferred project picking adds a linked first task for the planned date', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-09-09T19:00:00Z'))
  await page.goto('/')
  await openView(page, 'Projects')
  await addProject(page, 'Synthetic next')
  await page.evaluate(async () => {
    const path = '/src/lib/store.ts'
    const { plannerStore } = await import(/* @vite-ignore */ path)
    plannerStore.setActivePlanDate('2026-09-10')
  })

  await generateDay(page)
  const pick = page.getByRole('dialog', { name: 'Pick projects', exact: true })
  await pick.getByRole('button', { name: 'Add to day', exact: true }).click()
  await expect(pick).toBeHidden()

  const firstTask = page.getByRole('region', { name: 'Daily plan' }).locator('[data-plan-text-input]').first()
  await expect(firstTask).toHaveText('Pick projects')
  await page.reload()
  await firstTask.getByRole('link', { name: 'Pick projects', exact: true }).click()

  await expect(pick.getByRole('heading', { name: 'thurs september 10', exact: true })).toBeVisible()
  await expect(pick.getByRole('button', { name: 'Add to day', exact: true })).toHaveCount(0)
  await pick.getByRole('button', { name: 'Synthetic next', exact: true }).click()
  await pick.getByRole('button', { name: 'Pick', exact: true }).click()
  await expect(pick).toBeHidden()
  const { projects } = await readState(page)
  expect(projects.find((project: any) => project.name === 'Synthetic next').activeSelection.start).toBe('2026-09-09T19:00:00.000Z')
})

test('the Projects page opens the project pick on demand', async ({ page, isMobile }) => {
  // Noon in Vancouver on the 9th.
  await page.clock.install({ time: new Date('2026-09-09T19:00:00Z') })
  await page.goto('/')
  await openView(page, 'Projects')
  await page.getByRole('button', { name: 'Pick', exact: true }).click()
  const pick = page.getByRole('dialog', { name: 'Pick projects', exact: true })
  await pick.getByRole('textbox', { name: 'New project name' }).fill('Synthetic picked')
  // Desktop navigation stays accessible while the picker is open.
  if (!isMobile) {
    await openView(page, 'Today')
    await expect(pick).toBeHidden()
    await openView(page, 'Projects')
    await expect(pick.getByRole('textbox', { name: 'New project name' })).toHaveValue('Synthetic picked')
  }
  await pick.getByRole('button', { name: 'Add', exact: true }).click()
  await pick.getByRole('button', { name: 'Pick', exact: true }).click()
  await expect(pick).toBeHidden()

  const { projects } = await readState(page)
  expect(projects.find((project: any) => project.name === 'Synthetic picked').activeSelection.start).toMatch(/^2026-09-09T19:00:/)
  await expect(page.locator('.project-card.active')).toHaveText(/Synthetic picked/)
})

test('the project pick opens Project sort', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-09-09T19:00:00Z') })
  await page.goto('/')
  await openView(page, 'Projects')
  await page.getByRole('button', { name: 'Pick', exact: true }).click()
  const pick = page.getByRole('dialog', { name: 'Pick projects', exact: true })
  await expectWordArt(pick.getByRole('heading', { name: 'Pick projects', exact: true }))
  await pick.getByRole('button', { name: 'Sort', exact: true }).click()
  await expect(pick).toBeHidden()
  const sort = page.getByRole('region', { name: 'Project sort' })
  await expect(sort).toBeVisible()
  await expectWordArt(sort.getByRole('heading', { name: 'Project sort', exact: true }))
})

// Transparent WordArt letters show only through their clipped gradient, so a
// theme that drops it would leave the title invisible.
async function expectWordArt(heading: Locator) {
  const art = heading.locator('.word-art')
  await expect(art).toBeVisible()
  expect(await art.evaluate((element) => {
    const style = getComputedStyle(element)
    return style.backgroundClip === 'text' && style.backgroundImage.includes('gradient')
  })).toBe(true)
}

test('Projects returns to Project sort or a pick left within a minute', async ({ page }) => {
  const start = Date.parse('2026-09-09T19:00:00Z')
  await page.clock.setFixedTime(start)
  await page.goto('/')
  await openView(page, 'Projects')
  const sortPage = page.getByRole('region', { name: 'Project sort' })
  await page.getByRole('button', { name: 'Sort', exact: true }).click()
  await expect(sortPage).toBeVisible()

  await openView(page, 'Notes')
  await page.clock.setFixedTime(start + 59_000)
  await openView(page, 'Projects')
  await expect(sortPage).toBeVisible()

  await openView(page, 'Notes')
  await page.clock.setFixedTime(start + 119_000)
  await openView(page, 'Projects')
  await expect(sortPage).toHaveCount(0)

  const pick = page.getByRole('dialog', { name: 'Pick projects', exact: true })
  await page.getByRole('button', { name: 'Pick', exact: true }).click()
  await expect(pick).toBeVisible()
  await page.keyboard.press('Alt+KeyN')
  await expect(pick).toBeHidden()
  await page.clock.setFixedTime(start + 178_000)
  await page.keyboard.press('Alt+KeyP')
  await expect(pick).toBeVisible()

  await page.keyboard.press('Alt+KeyN')
  await page.clock.setFixedTime(start + 239_000)
  await page.keyboard.press('Alt+KeyP')
  await expect(page.getByRole('button', { name: 'Pick', exact: true })).toBeVisible()
  await expect(pick).toHaveCount(0)
})

test('searching projects filters every section by name or task', async ({ page }) => {
  await page.goto('/')
  await openView(page, 'Projects')
  await addProject(page, 'Synthetic garden')
  await addProject(page, 'Synthetic shed')
  await addProject(page, 'Synthetic fence')
  await page.locator('.project-card', { hasText: 'Synthetic shed' }).click()
  const details = page.getByRole('dialog', { name: 'Synthetic shed details', exact: true })
  await addTask(details, 'Store the garden tools')
  await details.getByRole('button', { name: 'Complete', exact: true }).click()
  await expect(details).toHaveCount(0)

  const search = page.getByRole('searchbox', { name: 'Search projects' })
  const names = page.locator('.project-card .project-name')
  await search.fill('GARDEN')
  await expect(names).toHaveText(['Synthetic garden', 'Synthetic shed:'])
  await expect(page.locator('.project-section h3')).toHaveText(['Open 1', 'Completed 1'])

  await search.fill('absent')
  await expect(names).toHaveCount(0)
  await expect(page.locator('.project-section')).toHaveCount(0)
  await page.getByRole('button', { name: 'Clear search', exact: true }).click()
  await expect(search).toHaveValue('')
  await expect(names).toHaveText(['Synthetic fence', 'Synthetic garden', 'Synthetic shed:'])
})
