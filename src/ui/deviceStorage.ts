/** window.localStorage, or null where reading the accessor throws (blocked storage). */
export function deviceStorage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}
