// The search drawer opens at once, whatever the shell says. When the shell
// also grants a Back entry ('owned'), Back closes the drawer and Forward
// reopens it. A refusal, a timeout, a cancel or no shell at all only drops the
// entry: the drawer stays open and its own close button dismisses it.
export function openSearchEntry(nav, ref, setOpen) {
  setOpen(true)
  if (typeof nav?.open !== 'function') return Promise.resolve()
  const handle = nav.open('memory-search', {
    onBack: () => {
      if (ref.current === handle) ref.current = null
      setOpen(false)
    },
    onForward: () => {
      ref.current = handle
      setOpen(true)
    },
  })
  ref.current = handle
  const drop = () => { if (ref.current === handle) ref.current = null }
  return Promise.resolve(handle?.outcome).then(
    (result) => { if (result?.status !== 'owned') drop() },
    drop,
  )
}
