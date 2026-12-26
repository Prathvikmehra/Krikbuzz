/**
 * Accessible disclosure popover menu with aria-expanded/aria-controls, Escape & outside-click close,
 * focus restoration to the trigger, and Arrow/Home/End keyboard traversal across contained controls.
 */
import {
  KeyboardEvent as ReactKeyboardEvent,
  ReactNode,
  useEffect,
  useId,
  useRef,
  useState
} from 'react';

interface MenuProps {
  triggerLabel: string;
  triggerContent: ReactNode;
  triggerClassName?: string;
  panelLabel: string;
  children: (helpers: { close: () => void }) => ReactNode;
}

function getFocusableElements(container: HTMLElement): HTMLElement[] {
  const selectors = [
    'a[href]',
    'button:not([disabled])',
    '[role="radio"]',
    'select:not([disabled])',
    'input:not([disabled])'
  ].join(', ');
  return Array.from(container.querySelectorAll<HTMLElement>(selectors)).filter(
    (el) => el.offsetParent !== null || el.getClientRects().length > 0
  );
}

export function Menu({
  triggerLabel,
  triggerContent,
  triggerClassName,
  panelLabel,
  children
}: MenuProps) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const panelId = useId();

  const closeAndFocusTrigger = () => {
    setOpen(false);
    requestAnimationFrame(() => {
      triggerRef.current?.focus();
    });
  };

  useEffect(() => {
    if (!open) return;

    const onPointerDown = (e: PointerEvent): void => {
      if (!rootRef.current) return;
      if (!rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };

    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.preventDefault();
        closeAndFocusTrigger();
      }
    };

    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  useEffect(() => {
    if (!open || !panelRef.current) return;
    const focusables = getFocusableElements(panelRef.current);
    if (focusables.length > 0) {
      focusables[0].focus();
    }
  }, [open]);

  const handlePanelKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (!panelRef.current) return;
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp' && e.key !== 'Home' && e.key !== 'End') {
      return;
    }

    const active = document.activeElement as HTMLElement | null;
    // Allow Horizontal/Vertical radio arrow keys inside radiogroup unless vertical Up/Down leaves.
    if (active?.getAttribute('role') === 'radio' && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
      return;
    }

    const items = getFocusableElements(panelRef.current);
    if (items.length === 0) return;
    const idx = active ? items.indexOf(active) : -1;

    e.preventDefault();
    if (e.key === 'Home') {
      items[0].focus();
      return;
    }
    if (e.key === 'End') {
      items[items.length - 1].focus();
      return;
    }
    if (e.key === 'ArrowDown') {
      items[(idx + 1 + items.length) % items.length].focus();
      return;
    }
    if (e.key === 'ArrowUp') {
      items[(idx - 1 + items.length) % items.length].focus();
    }
  };

  return (
    <div ref={rootRef} className="menu-anchor">
      <button
        ref={triggerRef}
        type="button"
        className={triggerClassName ? `ui-menu-trigger ${triggerClassName}` : 'ui-menu-trigger'}
        aria-label={triggerLabel}
        aria-haspopup="true"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen((prev) => !prev)}
      >
        {triggerContent}
      </button>

      {open ? (
        <div
          ref={panelRef}
          id={panelId}
          className="menu-popover"
          role="region"
          aria-label={panelLabel}
          onKeyDown={handlePanelKeyDown}
        >
          {children({ close: () => setOpen(false) })}
        </div>
      ) : null}
    </div>
  );
}
