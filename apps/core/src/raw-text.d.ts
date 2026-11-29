/** A file imported as its text (the `rawText` plugin in tsup.config.ts; Vite in tests). */
declare module "*?raw" {
  const text: string;
  export default text;
}
