/**
 * Gold-accented innings summary card displaying the headline and three icon-led highlights.
 */
import { Award, Flame, TrendingUp } from 'lucide-react';
import { InningsSummaryItem } from '../api';
import { Badge, Card, Chip, Icon } from './kit';

interface SummaryCardProps {
  summary: InningsSummaryItem;
}

const HIGHLIGHT_ICONS = [Award, Flame, TrendingUp] as const;

export function SummaryCard({ summary }: SummaryCardProps) {
  return (
    <Card as="article" className="summary-card" aria-label={`Innings ${summary.innings} summary`}>
      <div className="summary-head">
        <Chip tone="gold">Innings {summary.innings} summary</Chip>
        {summary.source === 'llm' ? <Badge tone="ai">AI</Badge> : null}
      </div>
      <h3 className="summary-headline">{summary.headline}</h3>
      <ul className="summary-highlights">
        {summary.highlights.map((item, idx) => {
          const RowIcon = HIGHLIGHT_ICONS[idx % HIGHLIGHT_ICONS.length];
          return (
            <li key={idx} className="summary-highlight-row">
              <Icon icon={RowIcon} size={16} />
              <span>{item}</span>
            </li>
          );
        })}
      </ul>
    </Card>
  );
}
