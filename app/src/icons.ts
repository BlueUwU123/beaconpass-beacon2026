/**
 * Inline SVG icons on a 20px grid, 1.75 stroke, drawn in currentColor.
 * They are decorative: the text next to them carries the meaning, so they are hidden from screen readers.
 */
const PATHS = {
  back: '<path d="M12.5 4.5 7 10l5.5 5.5"/>',
  pin: '<path d="M10 17.5s5-4.6 5-8.5a5 5 0 0 0-10 0c0 3.9 5 8.5 5 8.5Z"/><circle cx="10" cy="9" r="1.8"/>',
  ticket:
    '<path d="M3 7.5A1.5 1.5 0 0 1 4.5 6h11A1.5 1.5 0 0 1 17 7.5v1a1.5 1.5 0 0 0 0 3v1a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 3 12.5v-1a1.5 1.5 0 0 0 0-3v-1Z"/><path d="M8 7v6" stroke-dasharray="1.5 2"/>',
  check: '<path d="m4.5 10.5 3.5 3.5 7.5-8"/>',
  alert: '<path d="M10 3.5 17.5 16h-15L10 3.5Z"/><path d="M10 8.5V12M10 14.1v.1"/>',
} as const

export const icon = (name: keyof typeof PATHS) =>
  `<svg class="icon" viewBox="0 0 20 20" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${PATHS[name]}</svg>`

/** The brand mark: the beacon light, an amber diamond. Also the attendance stamp and the success mark. */
export const beacon = (size = 20) =>
  `<svg class="beacon" viewBox="0 0 20 20" width="${size}" height="${size}" aria-hidden="true"><rect x="4.4" y="4.4" width="11.2" height="11.2" rx="2" transform="rotate(45 10 10)" fill="currentColor"/></svg>`
