export const PALETTE_EVENT = 'hublo:command-palette';

export function openCommandPalette() {
  window.dispatchEvent(new Event(PALETTE_EVENT));
}
