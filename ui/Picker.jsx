import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { Check, ChevronDown, Search } from '@openai/apps-sdk-ui/components/Icon'

// A themed single-choice picker that replaces the browser's native <select>.
// Button + listbox popover; type-to-search for long lists; full keyboard
// support (arrows, Home/End, Enter, Escape) and focus returns to the button.
export function Picker({
  value,
  options,
  onChange,
  label,
  searchable = false,
  className = '',
  width,
  id,
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const rootRef = useRef(null);
  const buttonRef = useRef(null);
  const listRef = useRef(null);
  const searchRef = useRef(null);
  const listId = useId();

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return q ? options.filter((o) => o.label.toLowerCase().includes(q)) : options;
  }, [options, query]);
  const current = options.find((o) => o.value === value);

  useEffect(() => {
    if (!open) return undefined;
    const index = Math.max(0, shown.findIndex((o) => o.value === value));
    setActive(index);
    requestAnimationFrame(() => {
      (searchable ? searchRef.current : listRef.current)?.focus();
      listRef.current?.querySelector(`[data-index="${index}"]`)?.scrollIntoView({ block: 'center' });
    });
    const onDown = (event) => { if (!rootRef.current?.contains(event.target)) close(false); };
    document.addEventListener('pointerdown', onDown);
    return () => document.removeEventListener('pointerdown', onDown);
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    listRef.current?.querySelector(`[data-index="${active}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [active]);

  const close = (refocus = true) => {
    setOpen(false);
    setQuery('');
    if (refocus) requestAnimationFrame(() => buttonRef.current?.focus());
  };
  const choose = (option) => {
    if (!option) return;
    onChange(option.value);
    close();
  };

  const onKeyDown = (event) => {
    if (event.key === 'ArrowDown') { event.preventDefault(); setActive((i) => Math.min(shown.length - 1, i + 1)); }
    else if (event.key === 'ArrowUp') { event.preventDefault(); setActive((i) => Math.max(0, i - 1)); }
    else if (event.key === 'Home') { event.preventDefault(); setActive(0); }
    else if (event.key === 'End') { event.preventDefault(); setActive(shown.length - 1); }
    else if (event.key === 'Enter') { event.preventDefault(); choose(shown[active]); }
    else if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(); }
    else if (event.key === 'Tab') close(false);
  };

  return (
    <div ref={rootRef} className={`mg-picker ${className}`} style={width ? { width } : undefined}>
      <button
        ref={buttonRef}
        id={id}
        type="button"
        className="mg-picker-btn"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-label={`${label}: ${current?.label || value}`}
        onClick={() => (open ? close(false) : setOpen(true))}
        onKeyDown={(event) => {
          if (!open && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) { event.preventDefault(); setOpen(true); }
        }}
      >
        <span className="mg-picker-value">{current?.label || value}</span>
        <ChevronDown aria-hidden="true" />
      </button>
      {open && (
        <div className="mg-picker-pop" onKeyDown={onKeyDown}>
          {searchable && (
            <label className="mg-picker-search">
              <Search aria-hidden="true" />
              <input
                ref={searchRef}
                type="text"
                autoComplete="off"
                spellCheck={false}
                placeholder="Search"
                aria-label={`Search ${label}`}
                aria-controls={listId}
                aria-activedescendant={shown[active] ? `${listId}-${active}` : undefined}
                value={query}
                onChange={(event) => { setQuery(event.target.value); setActive(0); }}
              />
            </label>
          )}
          <div
            ref={listRef}
            id={listId}
            role="listbox"
            aria-label={label}
            tabIndex={searchable ? -1 : 0}
            aria-activedescendant={!searchable && shown[active] ? `${listId}-${active}` : undefined}
            className="mg-picker-list mg-scroll"
          >
            {shown.map((option, index) => (
              <div
                key={option.value}
                id={`${listId}-${index}`}
                data-index={index}
                role="option"
                aria-selected={option.value === value}
                className={`mg-picker-opt${index === active ? ' is-active' : ''}${option.value === value ? ' is-selected' : ''}`}
                onPointerMove={() => setActive(index)}
                onClick={() => choose(option)}
              >
                <span>{option.label}</span>
                {option.value === value ? <Check aria-hidden="true" /> : null}
              </div>
            ))}
            {!shown.length && <div className="mg-picker-empty">No matches</div>}
          </div>
        </div>
      )}
    </div>
  );
}
