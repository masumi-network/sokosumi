import { NEW_TASK_HASH } from "@/hooks/effects/use-new-task-from-hash";

/**
 * The most the encoded prompt may take in the address. Title, link and
 * selection are cut from the end, whole characters only, until they fit, so
 * an emoji is never split and the bookmark always opens.
 */
export const PROMPT_FRAGMENT_LIMIT = 6000;

/**
 * The address of the "Save to Sokosumi" bookmark. Clicked on any web page, it
 * opens this Sokosumi's Tasks in a new tab with the page title, its link and
 * any selected text as a quote in the address fragment, which
 * `useNewTaskFromHash` turns into a prefilled New task. A fragment never
 * reaches a server, and nothing is read or created until the reader presses
 * Create.
 *
 * The code stays free of `%` and line breaks: browsers decode `%` in a
 * bookmark address and drop line breaks, which would change the code.
 */
export function saveToSokosumiBookmarklet(origin: string): string {
  const tasksUrl = JSON.stringify(`${origin}/tasks${NEW_TASK_HASH}`);
  const L = PROMPT_FRAGMENT_LIMIT;
  return `javascript:(()=>{const s=String(getSelection()).trim();let c=[...(document.title+'\\n'+location.href+(s?'\\n\\n> '+s.replace(/\\n/g,'\\n> '):''))],e=encodeURIComponent(c.join(''));while(e.length>${L}){c=c.slice(0,Math.floor(c.length*${L}/e.length)-1);e=encodeURIComponent(c.join(''))}open(${tasksUrl}+e,'_blank')})()`;
}
