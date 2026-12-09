// Vite's ?raw imports: a file's text as a string (visual/page.ts inlines ohmenSch.js).
declare module '*?raw' {
  const text: string
  export default text
}
