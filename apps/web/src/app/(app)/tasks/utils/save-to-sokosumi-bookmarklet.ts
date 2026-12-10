import { NEW_TASK_HASH } from "@/hooks/effects/use-new-task-from-hash";

/**
 * Selected text past this many characters is cut, whole characters only, so
 * an emoji is never split and the address stays a few kilobytes.
 */
const SELECTION_LIMIT = 1000;

/**
 * The address of the "Save to Sokosumi" bookmark. Clicked on any web page, it
 * opens this Sokosumi's Tasks in a new tab with the page title, its link and
 * any selected text as a quote in the address fragment, which
 * `useNewTaskFromHash` turns into a prefilled New task. A fragment never
 * reaches a server, and nothing is created until the reader presses Create.
 *
 * The code stays free of `%` and line breaks: browsers decode `%` in a
 * bookmark address and drop line breaks, which would change the code.
 */
export function saveToSokosumiBookmarklet(origin: string): string {
  const tasksUrl = JSON.stringify(`${origin}/tasks${NEW_TASK_HASH}`);
  return `javascript:(()=>{const s=[...String(getSelection()).trim()].slice(0,${SELECTION_LIMIT}).join('').trim();open(${tasksUrl}+encodeURIComponent(document.title+'\\n'+location.href+(s?'\\n\\n> '+s.replace(/\\n/g,'\\n> '):'')),'_blank')})()`;
}
