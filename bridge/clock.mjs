/** Local date and time as "2026-11-18 14:05": the owner's clock, not UTC. */
export function stamp(now = new Date()) {
  const pad = (n) => String(n).padStart(2, '0')
  return (
    `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ` +
    `${pad(now.getHours())}:${pad(now.getMinutes())}`
  )
}
