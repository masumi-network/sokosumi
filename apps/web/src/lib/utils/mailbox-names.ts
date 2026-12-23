/**
 * What a list calls a Mailbox: its display name with the address under it, or
 * the address alone when no name is set or the name only repeats it.
 */
export function mailboxNames({
  displayName,
  address,
}: {
  displayName: string;
  address: string;
}): { name: string; detail?: string } {
  const name = displayName.trim();
  return !name || name.toLowerCase() === address.toLowerCase()
    ? { name: address }
    : { name, detail: address };
}
