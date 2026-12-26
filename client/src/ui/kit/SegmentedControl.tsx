/**
 * Accessible segmented radio control (role="radiogroup") supporting Left/Right arrow navigation.
 * Used for choosing the System / Light / Dark broadcast theme with 44px touch targets.
 */
import { KeyboardEvent, useRef } from 'react';

export interface SegmentedOption<T extends string> {
  value: T;
  label: string;
}

interface SegmentedControlProps<T extends string> {
  label: string;
  value: T;
  options: readonly SegmentedOption<T>[];
  onChange: (value: T) => void;
}

export function SegmentedControl<T extends string>({
  label,
  value,
  options,
  onChange
}: SegmentedControlProps<T>) {
  const btnRefs = useRef<(HTMLButtonElement | null)[]>([]);

  const handleKeyDown = (idx: number, e: KeyboardEvent<HTMLButtonElement>) => {
    let next: number | null = null;
    if (e.key === 'ArrowRight') next = (idx + 1) % options.length;
    else if (e.key === 'ArrowLeft') next = (idx - 1 + options.length) % options.length;

    if (next !== null) {
      e.preventDefault();
      e.stopPropagation();
      onChange(options[next].value);
      btnRefs.current[next]?.focus();
    }
  };

  return (
    <div className="segmented" role="radiogroup" aria-label={label}>
      {options.map((opt, idx) => {
        const checked = opt.value === value;
        return (
          <button
            key={opt.value}
            ref={(el) => {
              btnRefs.current[idx] = el;
            }}
            type="button"
            role="radio"
            aria-checked={checked}
            tabIndex={checked ? 0 : -1}
            className={`segmented-btn${checked ? ' segmented-btn-active' : ''}`}
            onClick={() => onChange(opt.value)}
            onKeyDown={(e) => handleKeyDown(idx, e)}
          >
            {opt.label}
          </button>
        );
      })}
    </div>
  );
}
