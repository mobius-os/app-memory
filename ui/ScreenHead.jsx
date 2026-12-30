import { useEffect, useState } from 'react'
import { ChevronLeft, X } from '@openai/apps-sdk-ui/components/Icon'
import { IconButton } from '@mobius/ui'

const PHONE = '(max-width: 640px)'

// On a phone Settings, Search and a note cover the whole app, so they are
// screens with a named way back. Wider frames show them as a window or drawer.
export function usePhone() {
  const [phone, setPhone] = useState(() => (
    typeof window !== 'undefined' && window.matchMedia?.(PHONE)?.matches === true
  ))
  useEffect(() => {
    const query = window.matchMedia?.(PHONE)
    if (!query?.addEventListener) return undefined
    const update = () => setPhone(query.matches)
    update()
    query.addEventListener('change', update)
    return () => query.removeEventListener('change', update)
  }, [])
  return phone
}

export function BackLink({ label, onClick, buttonRef }) {
  return (
    <button ref={buttonRef} type="button" className="m-back" aria-label={`Back to ${label}`} onClick={onClick}>
      <ChevronLeft aria-hidden="true" /><span>{label}</span>
    </button>
  )
}

export function ScreenHead({ phone, title, titleId, description, onClose, closeLabel, closeRef }) {
  return (
    <header className="mg-head">
      {phone && <BackLink label="Memory" buttonRef={closeRef} onClick={onClose} />}
      <div className="mg-head-row">
        <div className="m-page-header" data-large={phone ? '' : undefined}>
          <div className="m-page-header__titles">
            <h2 id={titleId} className="m-page-header__title">{title}</h2>
            {description ? <p className="m-page-header__description">{description}</p> : null}
          </div>
        </div>
        {!phone && <IconButton ref={closeRef} label={closeLabel} icon={<X />} onClick={onClose} />}
      </div>
    </header>
  )
}
