export function unreadLabel(count: number) {
  return `${count} new ${count === 1 ? "message" : "messages"}`;
}

export function ChatCount({ count }: { count: number }) {
  if (!count) return null;
  return (
    <span key={count} className="chat-count num">
      <span aria-hidden="true">{count > 99 ? "99+" : `+${count}`}</span>
      <span className="sr-only">{unreadLabel(count)}</span>
    </span>
  );
}
