import { formatMoney } from "../../../lib/money";
import { CATEGORY_COLOR_VARS, type CategorySpend } from "../api/analyticsApi";
import { buildDonutSegments, DONUT_RADIUS, DONUT_VIEW } from "../chartMath";

interface CategoryDonutChartProps {
  categories: CategorySpend[];
  totalMinor: number;
  currency?: string;
}

/** Donut chart with a center total and a color-matched SVG legend. */
export function CategoryDonutChart({ categories, totalMinor, currency = "INR" }: CategoryDonutChartProps) {
  const visible = categories.filter((c) => c.amountMinor > 0);
  const total = Math.max(totalMinor, 1);
  const segments = buildDonutSegments(visible, totalMinor);

  return (
    <div className="donut">
      <svg viewBox={`0 0 ${DONUT_VIEW} ${DONUT_VIEW}`} width="100%" aria-hidden="true" style={{ maxWidth: 210 }}>
        <circle
          cx={DONUT_VIEW / 2}
          cy={DONUT_VIEW / 2}
          r={DONUT_RADIUS}
          fill="none"
          stroke="currentColor"
          strokeOpacity={0.08}
          strokeWidth={22}
        />
        {segments.map((segment) => (
          <circle
            key={segment.category}
            cx={DONUT_VIEW / 2}
            cy={DONUT_VIEW / 2}
            r={DONUT_RADIUS}
            fill="none"
            style={{ stroke: CATEGORY_COLOR_VARS[segment.category] }}
            strokeWidth={22}
            strokeDasharray={`${segment.dash} ${segment.rest}`}
            strokeDashoffset={segment.offset}
            strokeLinecap="butt"
          >
            <title>{`${segment.category}: ${formatMoney(segment.amountMinor, currency)}`}</title>
          </circle>
        ))}
      </svg>
      <div className="donut__center">
        <span className="donut__total">{formatMoney(totalMinor, currency)}</span>
        <span className="donut__caption">spent</span>
      </div>

      <ul className="donut__legend" aria-label="Category breakdown">
        {visible.map((entry) => {
          const percent = Math.round((entry.amountMinor / total) * 100);
          return (
            <li key={entry.category} className="donut__legend-item">
              <span
                className="donut__swatch"
                aria-hidden="true"
                style={{ backgroundColor: CATEGORY_COLOR_VARS[entry.category] }}
              />
              <span className="donut__legend-label">{entry.category}</span>
              <span className="donut__legend-value">
                {formatMoney(entry.amountMinor, currency)}
                <span className="donut__legend-percent">{percent}%</span>
              </span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
