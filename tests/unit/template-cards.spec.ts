import { expect, test } from '@playwright/test'
import { createDailyTemplate, createListTemplate, createListTemplateItem, createTemplateItem, createTemplateOption } from '../../src/lib/planner'
import { dayTemplateCard, listTemplateCard } from '../../src/lib/templateCards'

test('day cards count nested rows and preview the first written options', () => {
  const row = (text: string) => ({ ...createTemplateItem(), options: [createTemplateOption(text, 100)], children: [] })
  const day = { ...createDailyTemplate('Weekday'), items: [{ ...row('Deep work'), children: [row('Phone away')] }, row(''), row('Lunch')] }
  expect(dayTemplateCard(day)).toMatchObject({ name: 'Weekday', size: '4', preview: 'Deep work, Lunch' })
})

test('list cards show expected words and flag lists over their maximum', () => {
  const list = createListTemplate('Evening')
  list.items = [createListTemplateItem('Tidy the desk')]
  expect(listTemplateCard(list, 2.6)).toMatchObject({ size: '3 words', over: false, preview: 'Tidy the desk' })
  expect(listTemplateCard({ ...list, maxExpectedWords: 2 }, 2.6)).toMatchObject({ size: '3 / 2 words', over: true })
})
