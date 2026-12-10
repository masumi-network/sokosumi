/** Selected text past this is cut, so the New task link stays well under URL limits. */
const SELECTION_LIMIT = 1500;

/**
 * The address of the "Save to Sokosumi" bookmark. Clicked on any web page, it
 * opens this Sokosumi's `/tasks?create=true&prompt=…` deep link in a new tab:
 * New task, prefilled with the page title, its link and any selected text as
 * a quote. Nothing is sent until the reader presses Create in Sokosumi.
 *
 * The code stays free of `%` and line breaks: browsers decode `%` in a
 * bookmark address and drop line breaks, which would change the code.
 */
export function saveToSokosumiBookmarklet(origin: string): string {
  const tasksUrl = JSON.stringify(`${origin}/tasks?create=true&prompt=`);
  return `javascript:(()=>{const s=String(getSelection()).trim().slice(0,${SELECTION_LIMIT});open(${tasksUrl}+encodeURIComponent(document.title+'\\n'+location.href+(s?'\\n\\n> '+s.replace(/\\n/g,'\\n> '):'')),'_blank')})()`;
}
