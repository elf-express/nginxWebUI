/** Adds the unit to a response size; nginx writes "-" when there is none, and that stays as it is. */
export function formatSize(size: string, unit: string): string {
  return /^\d+$/.test(size) ? `${size} ${unit}` : size
}

// Anchored, with fixed-length parts only, so neither backtracks.
const ERROR_TIME = /^(\d{4})\/(\d{2})\/(\d{2}) (\d{2}:\d{2}):\d{2}$/
const ACCESS_TIME = /^(\d{2})\/([A-Z][a-z]{2})\/(\d{4}):(\d{2}:\d{2}):\d{2} [+-]\d{4}$/
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** Cuts an error.log or access.log time to the minute, as written in the log; any other shape stays as it is. */
export function formatLogTime(time: string): string {
  const error = ERROR_TIME.exec(time)
  if (error) return `${error[1]}-${error[2]}-${error[3]} ${error[4]}`
  const access = ACCESS_TIME.exec(time)
  const month = access ? MONTHS.indexOf(access[2]) + 1 : 0
  return access && month > 0 ? `${access[3]}-${String(month).padStart(2, '0')}-${access[1]} ${access[4]}` : time
}

/** Appends the country label to the IP; an unusable code or an unknown country leaves the IP alone. */
export function ipWithCountry(ip: string, country: string, label: (code: string) => string): string {
  if (!/^[a-z]{2}$/i.test(country)) return ip
  const name = label(country)
  return name === '\u2014' ? ip : `${ip} ${name}`
}

/** Content widths, in px, from which every column of the table is readable. */
const TABLE_MIN_WIDTH = { access: 900, error: 700 } as const

/** Picks the layout for the width of the viewer, not of the window: menus and panels take their share first. */
export function layoutFor(role: 'access' | 'error', width: number): 'table' | 'cards' {
  return width >= TABLE_MIN_WIDTH[role] ? 'table' : 'cards'
}
