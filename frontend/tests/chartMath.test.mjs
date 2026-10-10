import assert from "node:assert/strict";
import test from "node:test";

import {
  buildAxisGrid,
  buildDonutSegments,
  buildMonthOptions,
  compactMoneyMinor,
  DONUT_CIRCUMFERENCE,
  MONTH_OPTION_COUNT,
  shiftMonthKey,
} from "../src/features/analytics/chartMath.ts";

const cat = (category, amountMinor) => ({ category, amountMinor });

test("axis grid keeps gridline positions from the minor-unit max", () => {
  assert.deepEqual(buildAxisGrid(100000), [75000, 50000, 25000]);
  assert.deepEqual(buildAxisGrid(4), [3, 2, 1]);
});

test("compact money converts minor units to major exactly once", () => {
  assert.equal(compactMoneyMinor(25000), "₹250");
  assert.equal(compactMoneyMinor(75000), "₹750");
  assert.equal(compactMoneyMinor(3750000), "₹37.5k");
  assert.equal(compactMoneyMinor(5000000), "₹50k");
  assert.equal(compactMoneyMinor(123456, "USD"), "USD 1.2k");
});

test("six trailing month options end at the reference month", () => {
  const options = buildMonthOptions("2024-06");
  assert.equal(options.length, MONTH_OPTION_COUNT);
  assert.deepEqual(options, ["2024-01", "2024-02", "2024-03", "2024-04", "2024-05", "2024-06"]);
  assert.deepEqual(buildMonthOptions("2024-02"), ["2023-09", "2023-10", "2023-11", "2023-12", "2024-01", "2024-02"]);
});

test("selector range is the month plus its five predecessors, bounded at the oldest", () => {
  const current = "2026-01";
  const options = buildMonthOptions(current);
  const earliest = shiftMonthKey(current, -(MONTH_OPTION_COUNT - 1));
  assert.equal(earliest, "2025-08");
  assert.equal(options[0], earliest, "oldest option equals the Previous-arrow boundary");
  assert.equal(options[options.length - 1], current, "newest option is the current month");
  assert.deepEqual(options, ["2025-08", "2025-09", "2025-10", "2025-11", "2025-12", "2026-01"]);
  assert.deepEqual(buildMonthOptions("2026-03"), ["2025-10", "2025-11", "2025-12", "2026-01", "2026-02", "2026-03"]);
});

test("donut segments preserve dash + rest === circumference, incl. tiny slices", () => {
  const segments = buildDonutSegments([cat("Food & Drinks", 9999), cat("Others", 1)], 10000);
  assert.equal(segments[0].offset, 0);
  for (const segment of segments) {
    assert.ok(Math.abs(segment.dash + segment.rest - DONUT_CIRCUMFERENCE) < 1e-9, "circumference invariant");
    assert.ok(segment.rest > 0, "remainder stays positive");
  }
  const tiny = segments[1];
  assert.ok(tiny.dash > 0, "tiny slice keeps a visible minimum");
  assert.ok(tiny.dash < DONUT_CIRCUMFERENCE / 10, "tiny slice is not inflated");
  assert.ok(segments[0].dash < DONUT_CIRCUMFERENCE, "large slice stays within the ring");
});
