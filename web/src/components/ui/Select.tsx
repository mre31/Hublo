import React, { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown } from 'lucide-react';

export type SelectOption<T extends string> = {
  value: T;
  label: React.ReactNode;
  /** Plain-text label used for type-ahead; defaults to the label when it is a string. */
  text?: string;
  disabled?: boolean;
};

type Props<T extends string> = {
  value: T;
  options: SelectOption<T>[];
  onChange: (value: T) => void;
  ariaLabel?: string;
  id?: string;
  /** "pill" is the compact control used in settings rows; "field" fills the width of a form. */
  variant?: 'pill' | 'field';
  disabled?: boolean;
  className?: string;
};

const MENU_MAX_HEIGHT = 280;

const textOf = <T extends string>(o: SelectOption<T>) =>
  (o.text ?? (typeof o.label === 'string' ? o.label : String(o.value))).toLowerCase();

/**
 * Glass-styled replacement for the native <select>. The menu is portalled to <body>
 * so dialogs and windows with overflow:hidden never clip it.
 */
export function Select<T extends string>({
  value,
  options,
  onChange,
  ariaLabel,
  id,
  variant = 'pill',
  disabled = false,
  className = '',
}: Props<T>) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const [rect, setRect] = useState<{ left: number; top: number; width: number; up: boolean } | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const typed = useRef({ text: '', at: 0 });
  const listId = useId();

  const selectedIndex = options.findIndex((o) => o.value === value);
  const selected = options[selectedIndex];

  const place = useCallback(() => {
    const el = triggerRef.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const wanted = Math.min(MENU_MAX_HEIGHT, options.length * 38 + 12);
    const below = window.innerHeight - r.bottom - 8;
    const up = below < wanted && r.top > below;
    const width = Math.max(r.width, 160);
    const left = Math.max(8, Math.min(r.left, window.innerWidth - width - 8));
    setRect({ left, top: up ? r.top - 6 : r.bottom + 6, width, up });
  }, [options.length]);

  const show = () => {
    if (disabled) return;
    setActive(selectedIndex >= 0 ? selectedIndex : firstEnabled(0, 1));
    place();
    setOpen(true);
  };

  const close = useCallback((refocus = true) => {
    setOpen(false);
    if (refocus) triggerRef.current?.focus();
  }, []);

  function firstEnabled(from: number, step: 1 | -1) {
    for (let i = from; i >= 0 && i < options.length; i += step) {
      if (!options[i].disabled) return i;
    }
    return -1;
  }

  const move = (from: number, step: 1 | -1) => {
    const next = firstEnabled(from + step, step);
    if (next >= 0) setActive(next);
  };

  const choose = (index: number) => {
    const option = options[index];
    if (!option || option.disabled) return;
    if (option.value !== value) onChange(option.value);
    close();
  };

  // Keep the menu glued to the trigger while the page scrolls or resizes.
  useLayoutEffect(() => {
    if (!open) return;
    const reposition = () => place();
    window.addEventListener('resize', reposition);
    window.addEventListener('scroll', reposition, true);
    return () => {
      window.removeEventListener('resize', reposition);
      window.removeEventListener('scroll', reposition, true);
    };
  }, [open, place]);

  useEffect(() => {
    if (!open) return;
    listRef.current?.focus({ preventScroll: true });
  }, [open]);

  useEffect(() => {
    if (!open || active < 0) return;
    listRef.current?.children[active]?.scrollIntoView({ block: 'nearest' });
  }, [open, active]);

  const typeAhead = (key: string) => {
    const now = Date.now();
    const state = typed.current;
    state.text = now - state.at > 700 ? key : state.text + key;
    state.at = now;
    const query = state.text.toLowerCase();
    const start = state.text.length === 1 ? active + 1 : active;
    for (let n = 0; n < options.length; n++) {
      const i = (start + n) % options.length;
      if (!options[i].disabled && textOf(options[i]).startsWith(query)) {
        setActive(i);
        return;
      }
    }
  };

  const onTriggerKeyDown = (e: React.KeyboardEvent) => {
    if (['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(e.key)) {
      e.preventDefault();
      show();
    }
  };

  const onListKeyDown = (e: React.KeyboardEvent) => {
    switch (e.key) {
      case 'ArrowDown':
        e.preventDefault();
        move(active, 1);
        break;
      case 'ArrowUp':
        e.preventDefault();
        move(active, -1);
        break;
      case 'Home':
        e.preventDefault();
        setActive(firstEnabled(0, 1));
        break;
      case 'End':
        e.preventDefault();
        setActive(firstEnabled(options.length - 1, -1));
        break;
      case 'Enter':
      case ' ':
        e.preventDefault();
        choose(active);
        break;
      case 'Escape':
        // Handled here so the window or dialog underneath does not close too.
        e.preventDefault();
        e.stopPropagation();
        close();
        break;
      case 'Tab':
        close(false);
        break;
      default:
        if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
          e.preventDefault();
          typeAhead(e.key);
        }
    }
  };

  const triggerClass =
    variant === 'pill'
      ? 'rounded-full bg-[var(--surface-2)] hover:bg-[var(--surface-3)] border border-[var(--border)] pl-3.5 pr-2.5 py-1.5 text-[0.84375rem] font-medium'
      : 'w-full rounded-full bg-[var(--surface-2)] border border-[var(--border)] hover:bg-[var(--surface-3)] focus-visible:border-[var(--accent)] pl-4 pr-3 py-2 text-[0.84375rem]';

  return (
    <>
      <button
        ref={triggerRef}
        id={id}
        type="button"
        role="combobox"
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        disabled={disabled}
        onClick={(e) => {
          e.stopPropagation();
          if (open) close();
          else show();
        }}
        onKeyDown={onTriggerKeyDown}
        className={`inline-flex items-center justify-between gap-2 text-left text-white outline-none transition-colors cursor-pointer focus-visible:ring-2 focus-visible:ring-[var(--accent)] disabled:opacity-50 disabled:cursor-not-allowed ${triggerClass} ${className}`}
      >
        <span className="truncate">{selected?.label ?? ''}</span>
        <ChevronDown
          aria-hidden="true"
          className={`h-4 w-4 shrink-0 text-white/55 transition-transform ${open ? 'rotate-180' : ''}`}
        />
      </button>

      {open &&
        rect &&
        createPortal(
          <div
            className="fixed inset-0 z-[90]"
            onClick={(e) => e.stopPropagation()}
            onPointerDown={(e) => {
              if (e.target === e.currentTarget) {
                e.stopPropagation();
                close(false);
              }
            }}
          >
            <ul
              ref={listRef}
              id={listId}
              role="listbox"
              tabIndex={-1}
              aria-label={ariaLabel}
              aria-activedescendant={active >= 0 ? `${listId}-${active}` : undefined}
              onKeyDown={onListKeyDown}
              onBlur={(e) => {
                if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOpen(false);
              }}
              style={{
                left: rect.left,
                width: rect.width,
                maxHeight: MENU_MAX_HEIGHT,
                ...(rect.up ? { bottom: window.innerHeight - rect.top } : { top: rect.top }),
              }}
              className="hublo-dialog fixed overflow-y-auto rounded-2xl p-1.5 outline-none"
            >
              {options.map((o, i) => {
                const isSelected = i === selectedIndex;
                return (
                  <li
                    key={o.value}
                    id={`${listId}-${i}`}
                    role="option"
                    aria-selected={isSelected}
                    aria-disabled={o.disabled || undefined}
                    onMouseMove={() => !o.disabled && active !== i && setActive(i)}
                    onClick={() => choose(i)}
                    className={`flex items-center justify-between gap-3 rounded-xl px-3 py-2 text-[0.84375rem] ${
                      o.disabled ? 'opacity-40 cursor-not-allowed' : 'cursor-pointer'
                    } ${i === active ? 'bg-white/[0.12]' : ''} ${
                      isSelected ? 'text-white font-medium' : 'text-white/80'
                    }`}
                  >
                    <span className="truncate">{o.label}</span>
                    {isSelected && <Check aria-hidden="true" className="h-4 w-4 shrink-0 text-[var(--accent)]" />}
                  </li>
                );
              })}
            </ul>
          </div>,
          document.body,
        )}
    </>
  );
}
