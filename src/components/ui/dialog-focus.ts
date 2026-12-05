/**
 * Returns focus to `target` when a native <dialog> has closed, unless focus has already moved on.
 *
 * A dialog's `close` event is queued as a task: the dialog is hidden and the browser has restored
 * focus before it fires. By then the user (or a test) may already have moved to another control,
 * and focusing the dialog's opener at that point would pull focus away from it (and close a menu
 * that had just opened there). So focus moves only if it is lost (on <body>) or still inside the
 * dialog.
 */
export function returnDialogFocus(dialog: HTMLDialogElement, target: HTMLElement | null | undefined) {
  const active = document.activeElement;
  if (!active || active === document.body || dialog.contains(active)) target?.focus();
}
