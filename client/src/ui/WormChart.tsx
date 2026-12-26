/**
 * Accessible inline-SVG run-rate worm chart and fallback <details> data table for the Scorecard tab.
 * Uses distinct stroke styles, point shapes, labelled wicket markers, and prefers-reduced-motion-safe CSS.
 */
import { useId } from 'react';
import { BallDto, MatchState } from '@domain/types';
import { WormPoint, wormSeries } from './wormSeries';

interface WormChartProps {
  balls: readonly BallDto[];
  oversLimit: number;
  battingFirst: string;
  battingSecond: string;
  matchState: MatchState;
}

const SVG_W = 640;
const SVG_H = 260;
const PAD_LEFT = 46;
const PAD_RIGHT = 20;
const PAD_TOP = 20;
const PAD_BOTTOM = 36;
const PLOT_W = SVG_W - PAD_LEFT - PAD_RIGHT;
const PLOT_H = SVG_H - PAD_TOP - PAD_BOTTOM;

function xFor(over: number, oversLimit: number): number {
  return PAD_LEFT + (over / Math.max(1, oversLimit)) * PLOT_W;
}

function yFor(runs: number, maxRuns: number): number {
  return PAD_TOP + PLOT_H - (runs / Math.max(1, maxRuns)) * PLOT_H;
}

function pointsToPolyline(points: readonly WormPoint[], oversLimit: number, maxRuns: number): string {
  return points.map((p) => `${xFor(p.over, oversLimit).toFixed(1)},${yFor(p.runs, maxRuns).toFixed(1)}`).join(' ');
}

export function WormChart({
  balls,
  oversLimit,
  battingFirst,
  battingSecond,
  matchState
}: WormChartProps) {
  const titleId = useId();
  const data = wormSeries({
    balls,
    oversLimit,
    matchState,
    battingFirst,
    battingSecond
  });

  const yTicks = [0, Math.round(data.maxRuns / 2), data.maxRuns];
  const xStep = data.oversLimit <= 10 ? 1 : 2;
  const xTicks: number[] = [];
  for (let o = 0; o <= data.oversLimit; o += xStep) {
    xTicks.push(o);
  }
  if (xTicks[xTicks.length - 1] !== data.oversLimit) {
    xTicks.push(data.oversLimit);
  }

  const maxOverRow = Math.max(data.innings1.oversCount, data.innings2?.oversCount ?? 0);

  return (
    <section className="card worm-card" aria-label="Run-rate worm chart">
      <div className="scoreboard-head" style={{ marginBottom: '0.5rem' }}>
        <h2 style={{ margin: 0, fontSize: '1.05rem' }}>Run-rate worm</h2>
        <span className="muted tabular" style={{ fontSize: '0.85rem' }}>
          {data.target !== null ? `Target ${data.target}` : `${data.oversLimit} overs`}
        </span>
      </div>

      <div className="worm-legend" aria-label="Chart legend">
        <span className="worm-legend-item">
          <svg width="24" height="12" aria-hidden="true">
            <line x1="2" y1="6" x2="22" y2="6" className="worm-line-1" />
            <circle cx="12" cy="6" r="3" className="worm-dot-1" />
          </svg>
          <span>{data.innings1.teamName} (solid, circles)</span>
        </span>
        {data.innings2 ? (
          <span className="worm-legend-item">
            <svg width="24" height="12" aria-hidden="true">
              <line x1="2" y1="6" x2="22" y2="6" className="worm-line-2" />
              <rect x="9" y="3" width="6" height="6" className="worm-dot-2" />
            </svg>
            <span>{data.innings2.teamName} (dashed, squares)</span>
          </span>
        ) : null}
        <span className="worm-legend-item">
          <span className="worm-wicket-pill" aria-hidden="true">
            W
          </span>
          <span>Wicket marker</span>
        </span>
        {data.target !== null ? (
          <span className="worm-legend-item">
            <svg width="24" height="12" aria-hidden="true">
              <line x1="2" y1="6" x2="22" y2="6" className="worm-target-line" />
            </svg>
            <span>Target ({data.target})</span>
          </span>
        ) : null}
      </div>

      <svg
        className="worm-svg"
        viewBox={`0 0 ${SVG_W} ${SVG_H}`}
        role="img"
        aria-labelledby={titleId}
      >
        <title id={titleId}>{data.summaryText}</title>

        {/* Horizontal grid & Y axis labels */}
        {yTicks.map((val) => {
          const y = yFor(val, data.maxRuns);
          return (
            <g key={val}>
              <line x1={PAD_LEFT} y1={y} x2={SVG_W - PAD_RIGHT} y2={y} className="worm-grid" />
              <text x={PAD_LEFT - 8} y={y + 4} textAnchor="end" className="worm-axis-text">
                {val}
              </text>
            </g>
          );
        })}

        {/* Vertical axis baseline & X axis over labels */}
        <line
          x1={PAD_LEFT}
          y1={PAD_TOP}
          x2={PAD_LEFT}
          y2={SVG_H - PAD_BOTTOM}
          className="worm-axis-line"
        />
        {xTicks.map((o) => {
          const x = xFor(o, data.oversLimit);
          return (
            <text
              key={o}
              x={x}
              y={SVG_H - PAD_BOTTOM + 18}
              textAnchor="middle"
              className="worm-axis-text"
            >
              {o}
            </text>
          );
        })}

        {/* Chase target horizontal line */}
        {data.target !== null ? (
          <g>
            <line
              x1={PAD_LEFT}
              y1={yFor(data.target, data.maxRuns)}
              x2={SVG_W - PAD_RIGHT}
              y2={yFor(data.target, data.maxRuns)}
              className="worm-target-line"
            />
            <text
              x={SVG_W - PAD_RIGHT - 4}
              y={yFor(data.target, data.maxRuns) - 5}
              textAnchor="end"
              className="worm-target-label"
            >
              Target {data.target}
            </text>
          </g>
        ) : null}

        {/* Innings 1: solid polyline + circle markers */}
        {data.innings1.points.length > 0 ? (
          <g>
            <polyline
              fill="none"
              points={pointsToPolyline(data.innings1.points, data.oversLimit, data.maxRuns)}
              className="worm-line-1"
            />
            {data.innings1.points.map((p) => (
              <circle
                key={`i1-${p.over}`}
                cx={xFor(p.over, data.oversLimit)}
                cy={yFor(p.runs, data.maxRuns)}
                r="3.5"
                className="worm-dot-1"
              />
            ))}
            {data.innings1.wicketMarkers.map((wm) => {
              const cx = xFor(wm.over, data.oversLimit);
              const cy = yFor(wm.runs, data.maxRuns);
              return (
                <g key={`i1w-${wm.over}`}>
                  <circle cx={cx} cy={cy} r="7" className="worm-wicket-circle" />
                  <text x={cx} y={cy + 3.5} textAnchor="middle" className="worm-wicket-text">
                    {wm.inOver > 1 ? `${wm.inOver}W` : 'W'}
                  </text>
                </g>
              );
            })}
          </g>
        ) : null}

        {/* Innings 2: dashed polyline + square markers */}
        {data.innings2 && data.innings2.points.length > 0 ? (
          <g>
            <polyline
              fill="none"
              points={pointsToPolyline(data.innings2.points, data.oversLimit, data.maxRuns)}
              className="worm-line-2"
            />
            {data.innings2.points.map((p) => {
              const cx = xFor(p.over, data.oversLimit);
              const cy = yFor(p.runs, data.maxRuns);
              return (
                <rect
                  key={`i2-${p.over}`}
                  x={cx - 3.5}
                  y={cy - 3.5}
                  width="7"
                  height="7"
                  className="worm-dot-2"
                />
              );
            })}
            {data.innings2.wicketMarkers.map((wm) => {
              const cx = xFor(wm.over, data.oversLimit);
              const cy = yFor(wm.runs, data.maxRuns);
              return (
                <g key={`i2w-${wm.over}`}>
                  <circle cx={cx} cy={cy} r="7" className="worm-wicket-circle" />
                  <text x={cx} y={cy + 3.5} textAnchor="middle" className="worm-wicket-text">
                    {wm.inOver > 1 ? `${wm.inOver}W` : 'W'}
                  </text>
                </g>
              );
            })}
          </g>
        ) : null}
      </svg>

      <details className="worm-table-details">
        <summary>Show data table</summary>
        <div
          className="table-wrap"
          style={{ marginTop: '0.5rem' }}
          tabIndex={0}
          role="region"
          aria-label="Run rate over comparison table"
        >
          <table>
            <thead>
              <tr>
                <th className="num">Over</th>
                <th className="num">{data.innings1.teamName} runs</th>
                <th className="num">Wickets</th>
                {data.innings2 ? (
                  <>
                    <th className="num">{data.innings2.teamName} runs</th>
                    <th className="num">Wickets</th>
                  </>
                ) : null}
              </tr>
            </thead>
            <tbody>
              {Array.from({ length: maxOverRow + 1 }, (_, over) => {
                const p1 = data.innings1.points.find((p) => p.over === over);
                const w1 = data.innings1.wicketMarkers.find((w) => w.over === over);
                const p2 = data.innings2?.points.find((p) => p.over === over);
                const w2 = data.innings2?.wicketMarkers.find((w) => w.over === over);
                return (
                  <tr key={over}>
                    <td className="num">{over}</td>
                    <td className="num">{p1 ? p1.runs : '—'}</td>
                    <td className="num">{w1 ? w1.wickets : '—'}</td>
                    {data.innings2 ? (
                      <>
                        <td className="num">{p2 ? p2.runs : '—'}</td>
                        <td className="num">{w2 ? w2.wickets : '—'}</td>
                      </>
                    ) : null}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </details>
    </section>
  );
}
