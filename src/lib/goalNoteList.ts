import { goalDaysUntilLapse, isGoalActiveOnDate, normalizeMatchTerms } from './goals'
import type { NoteClipboardBlock } from './noteClipboard'
import { escapeHTML } from './planner'
import type { Goal, GoalCompletion } from './types'

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/**
 * One note bullet per goal: the bold name, then its schedule, status, history
 * and matching words. Goals keep the order they are given in.
 */
export function goalNoteListBlocks(goals: Goal[], completions: GoalCompletion[], currentDate: string): NoteClipboardBlock[] {
  return goals.map((goal) => {
    const details = goalNoteDetails(goal, completions, currentDate)
    return {
      kind: 'bullet',
      depth: 0,
      html: `<b>${escapeHTML(goal.name)}</b>: ${escapeHTML(details)}`,
      text: `${goal.name}: ${details}`,
      done: false,
      number: 0,
    }
  })
}

function goalNoteDetails(goal: Goal, completions: GoalCompletion[], currentDate: string): string {
  const year = currentDate.slice(0, 4)
  const goalCompletions = completions.filter((completion) => completion.goalId === goal.id && completion.date <= currentDate)
  const lastDone = goalCompletions.reduce<string | null>((latest, completion) => (latest === null || completion.date > latest ? completion.date : latest), null)
  const active = isGoalActiveOnDate(goal, currentDate)
  const parts = [goal.cadenceDays === 1 ? 'daily' : `every ${goal.cadenceDays} days`]

  if (active) {
    const days = goalDaysUntilLapse(goal, completions, currentDate)
    if (days !== null) parts.push(days < 0 ? `overdue ${plural(-days, 'day')}` : days === 0 ? 'due today' : `due in ${plural(days, 'day')}`)
  } else {
    const endDate = goal.activityPeriods.at(-1)?.endDate
    parts.push(endDate ? `archived ${shortDate(endDate, year)}` : 'archived')
  }

  parts.push(lastDone ? `done ${plural(goalCompletions.length, 'time')}, last ${shortDate(lastDone, year)}` : 'never done')

  const startDate = goal.activityPeriods[0]?.startDate
  if (startDate) parts.push(`since ${shortDate(startDate, year)}`)

  const terms = normalizeMatchTerms(goal.matchTerms)
  const nameOnly = terms.length === 1 && terms[0] === goal.name.trim().toLocaleLowerCase()
  if (terms.length > 0 && !nameOnly) parts.push(`matches ${terms.join(', ')}`)

  return parts.join(' · ')
}

function plural(count: number, unit: string) {
  return `${count} ${unit}${count === 1 ? '' : 's'}`
}

function shortDate(date: string, currentYear: string) {
  const [year, month, day] = date.split('-')
  const label = `${MONTHS[Number(month) - 1]} ${Number(day)}`
  return year === currentYear ? label : `${label}, ${year}`
}
