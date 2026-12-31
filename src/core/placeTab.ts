// Places is shared by the browser drawer and the immersive toolbar. Seat
// is a separate shortcut in both and should never change this preference.
export const placeTabs = ['scenes', 'rooms', 'views'] as const;
export type PlaceTab = typeof placeTabs[number];
const key = 'locus-web.places-tab';
let current: PlaceTab | undefined;

export function lastPlaceTab(): PlaceTab {
  if (current) return current;
  try {
    const stored = localStorage.getItem(key);
    current = placeTabs.find(tab => tab === stored);
  } catch { /* Storage may be disabled. */ }
  return current ??= 'scenes';
}

export function rememberPlaceTab(tab: PlaceTab): void {
  if (current === tab) return;
  current = tab;
  try { localStorage.setItem(key, tab); } catch { /* Keep it for this session. */ }
}
