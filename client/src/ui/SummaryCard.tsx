/**
 * Compact card showing a grounded innings summary headline and its three key highlights.
 * Rendered at the top of the Live feed and at the top of each Scorecard innings section.
 */
import { InningsSummaryItem } from '../api';

interface SummaryCardProps {
  summary: InningsSummaryItem;
}

export function SummaryCard({ summary }: SummaryCardProps) {
  return (
    <article
      className="card summary-card"
      aria-label={`Innings ${summary.innings} summary`}
    >
      <div className="summary-head">
        <span className="badge badge-accent">Innings {summary.innings} summary</span>
        {summary.source === 'llm' ? <span className="badge badge-ai">AI</span> : null}
      </div>
      <h3 className="summary-headline">{summary.headline}</h3>
      <ul className="summary-highlights">
        {summary.highlights.map((item, idx) => (
          <li key={idx}>{item}</li>
        ))}
      </ul>
    </article>
  );
}
