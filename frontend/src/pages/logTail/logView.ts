/** Adds the unit to a response size; nginx writes "-" when there is none, and that stays as it is. */
export function formatSize(size: string, unit: string): string {
  return /^\d+$/.test(size) ? `${size} ${unit}` : size
}

/** Content widths, in px, from which every column of the table is readable. */
const TABLE_MIN_WIDTH = { access: 900, error: 700 } as const

/** Picks the layout for the width of the viewer, not of the window: menus and panels take their share first. */
export function layoutFor(role: 'access' | 'error', width: number): 'table' | 'cards' {
  return width >= TABLE_MIN_WIDTH[role] ? 'table' : 'cards'
}
