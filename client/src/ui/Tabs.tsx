/**
 * Accessible tab strip supporting Live and Scorecard views with WAI-ARIA arrow-key navigation.
 * Keeps touch targets >=44x44px and links each tab to its tabpanel via aria-controls.
 */
import { KeyboardEvent, useRef } from 'react';

export type MatchTab = 'live' | 'scorecard';

interface TabsProps {
  activeTab: MatchTab;
  onChange: (tab: MatchTab) => void;
}

const TAB_LIST: readonly { id: MatchTab; label: string }[] = [
  { id: 'live', label: 'Live' },
  { id: 'scorecard', label: 'Scorecard' }
];

export function Tabs({ activeTab, onChange }: TabsProps) {
  const btnRefs = useRef<(HTMLButtonElement | null)[]>([]);

  const handleKeyDown = (index: number, e: KeyboardEvent<HTMLButtonElement>): void => {
    let nextIndex: number | null = null;
    if (e.key === 'ArrowRight') nextIndex = (index + 1) % TAB_LIST.length;
    else if (e.key === 'ArrowLeft') nextIndex = (index - 1 + TAB_LIST.length) % TAB_LIST.length;
    else if (e.key === 'Home') nextIndex = 0;
    else if (e.key === 'End') nextIndex = TAB_LIST.length - 1;

    if (nextIndex !== null) {
      e.preventDefault();
      onChange(TAB_LIST[nextIndex].id);
      btnRefs.current[nextIndex]?.focus();
    }
  };

  return (
    <div className="tablist" role="tablist" aria-label="Match sections">
      {TAB_LIST.map((tab, idx) => {
        const selected = tab.id === activeTab;
        return (
          <button
            key={tab.id}
            ref={(el) => {
              btnRefs.current[idx] = el;
            }}
            id={`tab-${tab.id}`}
            type="button"
            role="tab"
            className="tab-btn"
            aria-selected={selected}
            aria-controls={`panel-${tab.id}`}
            tabIndex={selected ? 0 : -1}
            onClick={() => onChange(tab.id)}
            onKeyDown={(e) => handleKeyDown(idx, e)}
          >
            {tab.label}
          </button>
        );
      })}
    </div>
  );
}
