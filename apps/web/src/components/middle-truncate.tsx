const EDGE_CHARS = 6;

export function MiddleTruncate({ text }: { text: string }) {
  if (text.length <= EDGE_CHARS * 2) {
    return <span>{text}</span>;
  }

  return (
    <span className="inline-flex" title={text}>
      <span>{text.slice(0, EDGE_CHARS)}</span>
      <span>...</span>
      <span>{text.slice(-EDGE_CHARS)}</span>
    </span>
  );
}
