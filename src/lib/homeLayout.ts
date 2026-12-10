/**
 * Where the home screen's icons sit. One flat order: the first four are the
 * dock, the rest fill pages of eight. Moving an icon swaps it with another, so
 * the dock and the pages always stay full.
 */

export const DOCK = 4
export const PER_PAGE = 8
const KEY = 'necmi.home'

/** A saved order, with anything unknown dropped and anything new at the end. */
export function arrange(saved: unknown, ids: readonly string[]): string[] {
  const known = Array.isArray(saved) ? [...new Set(saved)].filter((x): x is string => ids.includes(x)) : []
  return [...known, ...ids.filter((id) => !known.includes(id))]
}

export function swap(order: string[], a: string, b: string): string[] {
  return order.map((x) => (x === a ? b : x === b ? a : x))
}

export function pages(order: string[]): string[][] {
  const out: string[][] = []
  for (let i = DOCK; i < order.length; i += PER_PAGE) out.push(order.slice(i, i + PER_PAGE))
  return out
}

export function loadOrder(ids: readonly string[]): string[] {
  try {
    return arrange(JSON.parse(localStorage.getItem(KEY) ?? 'null'), ids)
  } catch {
    return [...ids]
  }
}

export function saveOrder(order: string[]): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(order))
  } catch {
    /* private mode: the order lasts until the window closes */
  }
}
