/**
 * Request/reply correlation for bridge -> browser asks (currently camera
 * captures). Extracted so disconnect cleanup and timer teardown can be tested
 * directly without spawning an Agent SDK session.
 */
export function createPendingRequests(send, isOpen) {
  const waiting = new Map()
  let seq = 0

  const ask = (kind, args, timeoutMs = 20_000) =>
    new Promise((resolve, reject) => {
      if (!isOpen()) {
        return reject(new Error('the interface is not connected'))
      }
      const id = `q${++seq}`
      const timer = setTimeout(() => {
        waiting.delete(id)
        reject(new Error('the interface did not answer in time'))
      }, timeoutMs)
      waiting.set(id, { resolve, reject, timer })
      send({ type: kind, id, ...args })
    })

  const resolve = (id, msg) => {
    const slot = waiting.get(id)
    if (!slot) return false
    waiting.delete(id)
    clearTimeout(slot.timer)
    slot.resolve(msg)
    return true
  }

  const abortAll = (reason = 'the interface disconnected') => {
    const err = new Error(reason)
    for (const slot of waiting.values()) {
      clearTimeout(slot.timer)
      slot.reject(err)
    }
    waiting.clear()
  }

  return {
    ask,
    resolve,
    abortAll,
    size: () => waiting.size,
  }
}
