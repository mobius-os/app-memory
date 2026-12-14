import { useEffect, useState } from 'react'

// Subscribe to one file in Memory's shared store and keep its parsed value.
export function useShared(store, path, parse) {
  const [value, setValue] = useState(null)
  useEffect(() => store.subscribe(path, ({ body, present, error }) => {
    if (error && body == null) return
    if (!present || body == null) { setValue(null); return }
    try { setValue(parse(body)) } catch { setValue(null) }
  }), [store, path])
  return value
}

export const parseLines = (body) => body.split('\n').filter(Boolean).flatMap((line) => {
  try { return [JSON.parse(line)] } catch { return [] }
})
