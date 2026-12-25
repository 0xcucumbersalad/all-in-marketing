import clsx from 'clsx'
import { Check, X } from 'lucide-react'
import { type KeyboardEvent, useEffect, useId, useRef, useState } from 'react'
import { Field, Input } from '@/components/ui/field'
import { type Country, countryName, searchCountries } from './countries'
import { MAX_COUNTRIES } from './draft'

const PAGE = 7

/** A search box over every country. Picked ones stay listed above it. */
export function CountryPicker({ value, onChange, error }: { value: string[]; onChange: (codes: string[]) => void; error?: string }) {
  const [query, setQuery] = useState('')
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(0)
  const [spoken, setSpoken] = useState('')
  const listId = useId()
  const input = useRef<HTMLInputElement>(null)
  const matches = searchCountries(query)
  const current = matches[active]
  const full = value.length >= MAX_COUNTRIES

  const show = () => setOpen(true)
  const search = (text: string) => {
    setQuery(text)
    setActive(0)
    show()
  }
  const remove = (code: string) => {
    onChange(value.filter((picked) => picked !== code))
    setSpoken(`${countryName(code)} removed`)
  }
  const toggle = ({ code, name }: Country) => {
    if (value.includes(code)) return remove(code)
    if (full) return setSpoken(`${MAX_COUNTRIES} countries is the most one ad can have`)
    onChange([...value, code])
    setSpoken(`${name} added`)
    if (query) search('')
  }

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    const move = (index: number) => {
      event.preventDefault()
      if (open) setActive(Math.max(0, Math.min(matches.length - 1, index)))
      else show()
    }
    if (event.key === 'ArrowDown') move(active + 1)
    else if (event.key === 'ArrowUp') move(active - 1)
    else if (event.key === 'PageDown') move(active + PAGE)
    else if (event.key === 'PageUp') move(active - PAGE)
    else if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
      event.preventDefault()
      if (!open) show()
      else if (current && !event.repeat) toggle(current)
    } else if (event.key === 'Escape' && (open || query)) {
      event.preventDefault()
      setOpen(false)
      setQuery('')
      setActive(0)
    } else if (event.key === 'Backspace' && !query) {
      const last = value.at(-1)
      if (last) remove(last)
    }
  }

  return (
    <div className="flex flex-col gap-2">
      <Field label="Countries" hint={full ? `${MAX_COUNTRIES} countries is the most one ad can have.` : undefined} error={error}>
        <div className="relative" onBlur={(event) => !event.currentTarget.contains(event.relatedTarget) && setOpen(false)}>
          <Input
            ref={input}
            role="combobox"
            aria-expanded={open}
            aria-controls={listId}
            aria-autocomplete="list"
            aria-activedescendant={open && current ? `${listId}-${current.code}` : undefined}
            autoComplete="off"
            spellCheck={false}
            placeholder={value.length > 0 ? 'Add another country' : 'Search countries'}
            value={query}
            onChange={(event) => search(event.target.value)}
            onClick={show}
            onKeyDown={onKeyDown}
          />
          {open ? <Options id={listId} matches={matches} active={active} picked={value} full={full} query={query} onHover={setActive} onPick={toggle} /> : null}
        </div>
      </Field>
      {value.length > 0 ? (
        <ul aria-label="Picked countries" className="flex flex-wrap gap-1.5">
          {value.map((code) => (
            <li key={code}>
              <button
                type="button"
                aria-label={`Remove ${countryName(code)}`}
                onClick={() => {
                  remove(code)
                  input.current?.focus()
                }}
                className="inline-flex h-7 items-center gap-1 rounded-control bg-sunken pr-1.5 pl-2.5 text-sm font-semibold hover:bg-line pointer-coarse:h-10"
              >
                {countryName(code)}
                <X size={14} aria-hidden className="text-muted" />
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      <span role="status" className="sr-only">
        {spoken}
      </span>
    </div>
  )
}

interface OptionsProps {
  id: string
  matches: Country[]
  active: number
  picked: string[]
  full: boolean
  query: string
  onHover: (index: number) => void
  onPick: (country: Country) => void
}

function Options({ id, matches, active, picked, full, query, onHover, onPick }: OptionsProps) {
  const box = useRef<HTMLDivElement>(null)
  const list = useRef<HTMLUListElement>(null)

  useEffect(() => {
    // Braces matter: newer browsers return a promise here, which React would take for a clean-up.
    box.current?.scrollIntoView({ block: 'nearest' })
  }, [])
  // Scrolls the list alone. scrollIntoView would move the page with every arrow press.
  useEffect(() => {
    const option = list.current?.children[active]
    if (!(option instanceof HTMLElement) || !list.current) return
    const { scrollTop, clientHeight } = list.current
    if (option.offsetTop < scrollTop) list.current.scrollTop = option.offsetTop
    else if (option.offsetTop + option.offsetHeight > scrollTop + clientHeight) list.current.scrollTop = option.offsetTop + option.offsetHeight - clientHeight
  }, [active])

  return (
    <div ref={box} className="absolute inset-x-0 top-full z-10 mt-1 scroll-mb-48 rounded-control border border-line bg-surface shadow-float lg:scroll-mb-6">
      <ul ref={list} id={id} role="listbox" aria-label="Countries" aria-multiselectable className="relative max-h-60 overflow-y-auto py-1">
        {matches.map(({ code, name }, index) => {
          const selected = picked.includes(code)
          return (
            // The keyboard is handled by the search box, which keeps the focus.
            <li
              key={code}
              id={`${id}-${code}`}
              role="option"
              aria-selected={selected}
              aria-disabled={(full && !selected) || undefined}
              onMouseDown={(event) => event.preventDefault()}
              onMouseMove={() => index !== active && onHover(index)}
              onClick={() => onPick({ code, name })}
              className={clsx(
                'flex h-8 cursor-pointer select-none items-center gap-2 px-2.5 pointer-coarse:h-11',
                index === active && 'bg-sunken',
                full && !selected && 'cursor-not-allowed text-muted',
              )}
            >
              <Check size={15} strokeWidth={2.5} aria-hidden className={clsx('shrink-0 text-pine', !selected && 'invisible')} />
              <span className={clsx('truncate', selected && 'font-semibold')}>{name}</span>
            </li>
          )
        })}
      </ul>
      {matches.length === 0 ? (
        <p role="status" className="px-3 pb-3 text-muted">
          No country matches “{query.trim()}”.
        </p>
      ) : null}
    </div>
  )
}
