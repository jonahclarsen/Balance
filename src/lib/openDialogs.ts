// Dialogs waiting on another page or day stay mounted but hidden, so they don't count.
export function isDialogOpen() {
  return document.querySelector('.overlay-backdrop:not([hidden]), dialog[open]') !== null
}
