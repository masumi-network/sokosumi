import { onTestFinished } from "vitest";
import { mountChatPage } from "./mount-chat-page";
import { renderTranscriptPage } from "./render-transcript-page";

export function openTranscript(search: string) {
  onTestFinished(() => {
    delete document.body.dataset.atEnd;
    delete document.body.dataset.wasAtEnd;
  });
  mountChatPage(() => renderTranscriptPage(search));
}

export function scroller() {
  return document.querySelector<HTMLElement>(".overflow-y-auto")!;
}

export function rowTop(id: string) {
  const row = document.querySelector<HTMLElement>(`[data-message-id="${id}"]`);
  return row
    ? row.getBoundingClientRect().top - scroller().getBoundingClientRect().top
    : Infinity;
}

export function distanceFromEnd() {
  const element = scroller();
  return getComputedStyle(element).flexDirection === "column-reverse"
    ? -element.scrollTop
    : element.scrollHeight - element.clientHeight - element.scrollTop;
}
