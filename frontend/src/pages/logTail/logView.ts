/** Adds the unit to a response size; nginx writes "-" when there is none, and that stays as it is. */
export function formatSize(size: string, unit: string): string {
  return /^\d+$/.test(size) ? `${size} ${unit}` : size
}
