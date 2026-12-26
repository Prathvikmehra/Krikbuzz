/**
 * Sticky pill-style segmented tab strip for Live, Scorecard, Predict, Board, Chat, and Ask.
 * Automatically centers active tabs in horizontally scrolling viewports and preserves ARIA tablist keyboard nav.
 */
import {
  ClipboardList,
  LucideIcon,
  MessageSquare,
  Radio,
  Sparkles,
  Target,
  Trophy
} from 'lucide-react';
import { KeyboardEvent, useEffect, useRef } from 'react';
import { Icon, VisuallyHidden } from './kit';

export type MatchTab = 'live' | 'scorecard' | 'predict' | 'leaderboard' | 'chat' | 'ask';

interface TabsProps {
  activeTab: MatchTab;
  onChange: (tab: MatchTab) => void;
  belowMiniBar?: boolean;
}

const TAB_LIST: readonly {
  id: MatchTab;
  label: string;
  srSuffix?: string;
  icon: LucideIcon;
}[] = [
  { id: 'live', label: 'Live', icon: Radio },
  { id: 'scorecard', label: 'Scorecard', icon: ClipboardList },
  { id: 'predict', label: 'Predict', icon: Target },
  { id: 'leaderboard', label: 'Board', srSuffix: ' leaderboard', icon: Trophy },
  { id: 'chat', label: 'Chat', icon: MessageSquare },
  { id: 'ask', label: 'Ask', icon: Sparkles }
];

export function Tabs({ activeTab, onChange, belowMiniBar = false }: TabsProps) {
  const listRef = useRef<HTMLDivElement | null>(null);
  const btnRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const mountedRef = useRef(false);

  useEffect(() => {
    if (!mountedRef.current) {
      mountedRef.current = true;
      return;
    }
    const idx = TAB_LIST.findIndex((t) => t.id === activeTab);
    const btn = idx >= 0 ? btnRefs.current[idx] : null;
    const container = listRef.current;
    if (btn && container) {
      const targetLeft = btn.offsetLeft - container.clientWidth / 2 + btn.offsetWidth / 2;
      container.scrollLeft = Math.max(0, targetLeft);
    }
  }, [activeTab]);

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
    <div className={`tablist-shell${belowMiniBar ? ' tablist-shell-with-mini' : ''}`}>
      <div className="tablist-scroller">
        <div ref={listRef} className="tablist" role="tablist" aria-label="Match sections">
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
                <Icon icon={tab.icon} size={16} />
                <span>
                  {tab.label}
                  {tab.srSuffix ? <VisuallyHidden>{tab.srSuffix}</VisuallyHidden> : null}
                </span>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
