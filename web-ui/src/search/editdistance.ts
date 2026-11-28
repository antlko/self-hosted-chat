/** True when a and b differ by exactly one insertion, deletion, substitution or adjacent transposition (a !== b). */
export function withinOne(a: string, b: string): boolean {
  if (a === b) return false;
  const la = a.length;
  const lb = b.length;
  if (Math.abs(la - lb) > 1) return false;
  let i = 0;
  while (i < la && i < lb && a[i] === b[i]) i++;
  if (la === lb) {
    if (a.slice(i + 1) === b.slice(i + 1)) return true; // substitution
    return a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2); // transposition
  }
  return la > lb ? a.slice(i + 1) === b.slice(i) : a.slice(i) === b.slice(i + 1);
}

/** Typo tolerance only for words of >= 5 letters without digits (IDs, numbers and codes must match exactly). */
export const fuzzyOk = (t: string): boolean => [...t].length >= 5 && !/\d/.test(t);

