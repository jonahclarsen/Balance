import { tick } from 'svelte'
import { rememberFocusReturn, type FocusReturn } from './focusReturn'

const FOCUSABLE = 'a[href], button, input, select, textarea, audio[controls], summary, [contenteditable="true"], [tabindex]'
const TEXT_FIELD = 'input, textarea, [contenteditable="true"]'

// Whether the latest input was Escape on a physical keyboard. Android's Back
// gesture sends an untrusted Escape. Registered on load, ahead of the app's own
// key handling, because that can close a modal before later listeners run.
let escapeKeyLast = false
for (const type of ['keydown', 'pointerdown'] as const) {
  window.addEventListener(type, (event) => {
    escapeKeyLast = event instanceof KeyboardEvent && event.isTrusted && event.key === 'Escape'
  }, { capture: true, passive: true })
}

function focusableElements(card: HTMLElement) {
  return Array.from(card.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((element) =>
    element.tabIndex >= 0 && !element.matches(':disabled') && !element.closest('[inert]') &&
    element.getClientRects().length > 0 && getComputedStyle(element).visibility !== 'hidden')
}

// Focus is the modal's to manage when it is nowhere, in the card, or on the
// page behind. Anything else, such as the find bar, floats above the modal.
function ownsFocus(card: HTMLElement) {
  const active = document.activeElement
  return !active || active === document.body || card.contains(active) || !!active.closest('.app-shell')
}

// Keeps the keyboard inside an open modal and hands focus back when it closes.
// Create it before the modal's content mounts, so a field that focuses itself
// is not mistaken for the opener.
export function createModalFocus() {
  let opener: FocusReturn | null = null
  let openerIsTextField = false
  let open = false

  return {
    async open(getCard: () => HTMLElement | undefined, isTopmost: () => boolean) {
      if (open) return
      open = true
      opener = rememberFocusReturn()
      openerIsTextField = !!document.activeElement?.matches(TEXT_FIELD)
      await tick()
      const card = getCard()
      if (!open || !card || !isTopmost() || card.contains(document.activeElement) || !ownsFocus(card)) return
      card.focus({ preventScroll: true })
    },

    async close(card: HTMLElement | undefined) {
      if (!open) return
      open = false
      const returnTo = opener
      opener = null
      // Refocusing text on a touch screen would raise the on-screen keyboard
      // again, unless a physical one closed the modal.
      const skip = openerIsTextField && !escapeKeyLast && window.matchMedia('(pointer: coarse)').matches
      await tick()
      const active = document.activeElement
      // Whatever closed the modal may already have moved focus somewhere new.
      if (skip || (active && active !== document.body && !card?.contains(active))) return
      returnTo?.restore()
    },

    // Runs after the content's own handlers, so an editor can still use Tab.
    keepTabInside(event: KeyboardEvent, card: HTMLElement) {
      if (event.key !== 'Tab' || event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || !ownsFocus(card)) return
      const elements = focusableElements(card)
      const first = elements[0] ?? card
      const last = elements.at(-1) ?? card
      const active = document.activeElement
      const outside = !card.contains(active)
      if (event.shiftKey ? outside || active === first || active === card : outside || active === last) {
        event.preventDefault()
        ;(event.shiftKey ? last : first).focus()
      }
    },
  }
}
