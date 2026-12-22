// A project is one task tree: its name is the only top-level task and its
// `items` are the tasks under it. Projects last edited before they had tasks,
// or edited since by an older version of the app, carry a text `description`
// instead. It reads as tasks and becomes real ones on the project's next edit.

import { createPlanItem, escapeHTML, htmlToPlainText, sanitizeInlineHTML, textWithLineBreaks } from './planner'
import type { Id, PlanItem, Project } from './types'

const INDENT = 2
const MARKER = /^(?:[-*•] |\d+\. |\[( |x|X)\] |# |> )/

// Devices converting the same text must agree on the new tasks' ids.
function textHash(text: string): string {
  let hash = 0x811c9dc5
  for (let index = 0; index < text.length; index += 1) hash = Math.imul(hash ^ text.charCodeAt(index), 0x01000193)
  return (hash >>> 0).toString(36)
}

// Each line becomes a task: list markers and blank lines go, indents nest, and
// a marked line's line break (a line indented to its text) stays in its task.
export function tasksFromDescription(projectId: Id, description: string, descriptionHtml?: string): PlanItem[] {
  if (!description.trim() && !descriptionHtml?.includes('data-balance-')) return []
  const lines = descriptionHtml
    ? sanitizeInlineHTML(descriptionHtml).split('<br>').map((line) => sanitizeInlineHTML(line))
    : description.split('\n').map((line) => escapeHTML(line))
  const idPrefix = `${projectId}-${textHash(lines.join('\n'))}`
  const roots: PlanItem[] = []
  const stack: { depth: number; item: PlanItem }[] = []
  let last: { item: PlanItem; column: number } | null = null

  for (const [index, line] of lines.entries()) {
    const spaces = /^ */.exec(line)![0].length
    let html = line.slice(spaces)
    let text = htmlToPlainText(html)
    const match = MARKER.exec(text)
    const marker = match && html.startsWith(escapeHTML(match[0])) ? match : null
    if (marker) {
      html = html.slice(escapeHTML(marker[0]).length)
      text = text.slice(marker[0].length)
    }
    if (!text.trim() && !html.includes('data-balance-')) {
      if (!marker) last = null
      continue
    }
    if (!marker && last && spaces === last.column) {
      last.item.html = `${last.item.html}<br>${html}`
      last.item.text = `${last.item.text}\n${text}`
      continue
    }
    const depth = Math.floor(spaces / INDENT)
    while (stack.length && stack[stack.length - 1]!.depth >= depth) stack.pop()
    const item: PlanItem = { ...createPlanItem(text), id: `${idPrefix}-${index}`, html, done: marker?.[1]?.toLowerCase() === 'x' }
    ;(stack.at(-1)?.item.children ?? roots).push(item)
    stack.push({ depth, item })
    last = marker ? { item, column: depth * INDENT + marker[0].length } : null
  }
  return roots
}

const taskCache = new WeakMap<Project, PlanItem[]>()

// The tasks under the project's name.
export function projectTasks(project: Project): PlanItem[] {
  let tasks = taskCache.get(project)
  if (!tasks) {
    const items = project.items ?? []
    tasks = items
    const converted = tasksFromDescription(project.id, project.description, project.descriptionHtml)
    if (converted.length) {
      const known = new Set<string>()
      visitTasks(items, (task) => known.add(task.id))
      const newTasks = converted.filter((task) => !known.has(task.id))
      if (newTasks.length) tasks = [...items, ...newTasks]
    }
    taskCache.set(project, tasks)
  }
  return tasks
}

const rootCache = new WeakMap<Project, PlanItem>()

// The whole project as a task, named after it and holding its tasks.
export function projectRootTask(project: Project): PlanItem {
  let root = rootCache.get(project)
  if (!root) {
    root = {
      ...createPlanItem(project.name),
      id: project.id,
      html: sanitizeInlineHTML(project.nameHtml ?? escapeHTML(project.name)),
      done: Boolean(project.completedAt),
      children: projectTasks(project),
    }
    rootCache.set(project, root)
  }
  return root
}

// Replaces the tasks under the name, retiring any description they came from.
export function withProjectTasks(project: Project, items: PlanItem[]): Project {
  const { descriptionHtml: _descriptionHtml, ...rest } = project
  return { ...rest, description: '', items }
}

function visitTasks(items: PlanItem[], visit: (task: PlanItem) => void) {
  for (const item of items) {
    visit(item)
    visitTasks(item.children, visit)
  }
}

const taskTextCache = new WeakMap<PlanItem[], string>()

// Every task's text, one per line, for search and card previews.
export function projectTasksText(project: Project): string {
  const items = projectTasks(project)
  const cached = taskTextCache.get(items)
  if (cached !== undefined) return cached

  const lines: string[] = []
  visitTasks(items, (task) => {
    const line = textWithLineBreaks(task).trim()
    if (line) lines.push(line)
  })
  const text = lines.join('\n')
  taskTextCache.set(items, text)
  return text
}
