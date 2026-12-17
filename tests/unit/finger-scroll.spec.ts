import { expect, test } from '@playwright/test'
import { limitScrollForNextTap } from '../../src/lib/fingerScroll'

test('a tap scrolls toward the top only until the next row reaches the finger', () => {
  // Next row 400–450 with the tap at 380: stop once its bottom is 16px below the tap.
  expect(limitScrollForNextTap(300, { top: 400, bottom: 450 }, 380)).toBe(54)
})

test('a scroll that stops short of the finger is kept', () => {
  expect(limitScrollForNextTap(40, { top: 400, bottom: 450 }, 380)).toBe(40)
  expect(limitScrollForNextTap(-50, { top: 400, bottom: 450 }, 380)).toBe(-50)
})

test('a row too short for the dead zone stops centered on the tap', () => {
  expect(limitScrollForNextTap(300, { top: 400, bottom: 420 }, 380)).toBe(30)
  expect(limitScrollForNextTap(300, { top: 400, bottom: 420 }, 380, 8)).toBe(32)
})
