/**
 * Focus the menu button that opened the import. After Import it is busy and
 * disabled (it shows the upload's progress), so focus the selected view tab
 * in `fallback` instead of dropping focus on the page.
 */
export function focusChatgptImportReturn(
  opener: HTMLButtonElement | null,
  fallback: HTMLElement | null,
) {
  if (opener && !opener.disabled && opener.isConnected) {
    opener.focus();
    return;
  }
  fallback
    ?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')
    ?.focus();
}
