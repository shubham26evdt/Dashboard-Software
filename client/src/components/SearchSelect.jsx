import { useEffect, useId, useRef, useState } from 'react';
import { Search } from 'lucide-react';

/** Names that start with what was typed come first, then the ones that only contain it. */
function matching(options, query) {
  if (!query) return options.slice(0, 100);
  const starts = [];
  const contains = [];
  for (const name of options) {
    const at = name.toLowerCase().indexOf(query);
    if (at === 0) starts.push(name);
    else if (at > 0) contains.push(name);
  }
  return [...starts, ...contains].slice(0, 100);
}

/**
 * A text box with a list to pick from. Typing filters the list, and what is typed is kept even when it is
 * not in the list. Arrow keys move, Enter picks, Escape closes the list.
 */
export default function SearchSelect({ id, value, onChange, options, placeholder, disabled, icon = false, invalid, ariaLabel, inputRef, empty = 'Nothing found' }) {
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState(false); // the whole list is shown until something is typed
  const [active, setActive] = useState(0);
  const listId = useId();
  const list = useRef(null);
  const matches = open ? matching(options, typed ? value.trim().toLowerCase() : '') : [];

  useEffect(() => {
    list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [active, open]);

  const show = () => {
    if (disabled || open) return;
    setTyped(false);
    setActive(Math.max(0, options.slice(0, 100).indexOf(value)));
    setOpen(true);
  };

  const pick = (name) => {
    onChange(name);
    setOpen(false);
  };

  function onKeyDown(e) {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!open) return show();
      setActive((i) => Math.min(Math.max(i + (e.key === 'ArrowDown' ? 1 : -1), 0), matches.length - 1));
    } else if (e.key === 'Enter') {
      e.preventDefault(); // Enter picks from the list; it must not press anything else
      if (open && matches[active]) pick(matches[active]);
    } else if (e.key === 'Escape' && open) {
      e.preventDefault();
      e.stopPropagation(); // the list closes, the page stays
      setOpen(false);
    } else if (e.key === 'Tab') {
      setOpen(false);
    }
    return undefined;
  }

  return (
    <div className={`ss${icon ? ' ss-icon' : ''}`} onBlur={(e) => !e.currentTarget.contains(e.relatedTarget) && setOpen(false)}>
      <input
        id={id}
        ref={inputRef}
        role="combobox"
        aria-expanded={open}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={open && matches[active] ? `${listId}-${active}` : undefined}
        aria-label={ariaLabel}
        aria-invalid={invalid || undefined}
        value={value}
        placeholder={placeholder}
        disabled={disabled}
        autoComplete="off"
        maxLength={120}
        onClick={show}
        onChange={(e) => {
          onChange(e.target.value);
          setTyped(true);
          setActive(0);
          setOpen(true);
        }}
        onKeyDown={onKeyDown}
      />
      {icon && <Search size={17} strokeWidth={2.6} aria-hidden="true" />}
      {open && !disabled && (
        <ul className="ss-list" id={listId} role="listbox" ref={list}>
          {matches.map((name, i) => (
            <li
              key={name}
              id={`${listId}-${i}`}
              role="option"
              aria-selected={i === active}
              onMouseDown={(e) => e.preventDefault()}
              onMouseEnter={() => setActive(i)}
              onClick={() => pick(name)}
            >
              {name}
            </li>
          ))}
          {!matches.length && <li className="ss-none">{empty}</li>}
        </ul>
      )}
    </div>
  );
}
