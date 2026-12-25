export function load<T>(key: string, fallback: () => T): T {
  const raw = localStorage.getItem(`ssp.${key}`);
  if (raw) {
    try {
      return JSON.parse(raw) as T;
    } catch {
      // Corrupted entry: start over.
    }
  }
  return fallback();
}

export const save = (key: string, value: unknown) => localStorage.setItem(`ssp.${key}`, JSON.stringify(value));
