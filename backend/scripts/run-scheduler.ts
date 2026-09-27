/**
 * Unified Railway cron one-shot entry point for reminders + recurring expenses.
 *
 * Runs every few minutes on deployment. Recurring first (per the P5 design: pre
 * reminders read each rule's next occurrence, so rules must be advanced before
 * reminder windows are evaluated), then the reminders scheduler (one-time due
 * reminders and recurring-head reminder windows). Finally disconnects and
 * exits.
 *
 * Exit code 1 indicates a systemic failure (connection) OR one or more
 * per-item failures in either stage, so the platform can surface a failed cron
 * run. Failures are isolated per item: one broken reminder/rule never aborts
 * the batch.
 *
 *   npm run scheduler:run
 */
import mongoose from "mongoose";
import { connectDatabase } from "../src/config/database.js";
import { todayUtcDayKey } from "../src/modules/recurring/recurrence.js";
import { processDueRules } from "../src/modules/recurring/recurring.service.js";
import { processDueReminders } from "../src/modules/reminders/reminder.service.js";

const main = async (): Promise<void> => {
  await connectDatabase();

  let failed = 0;

  const todayKey = todayUtcDayKey();
  console.log(`[recurring] processing due rules for ${todayKey}`);
  const recurring = await processDueRules(todayKey);
  console.log(
    `[recurring] done: processed=${recurring.processed} generated=${recurring.generated} failed=${recurring.failed}`,
  );
  failed += recurring.failed;

  console.log("[reminders] processing due reminders");
  const reminders = await processDueReminders();
  console.log(
    `[reminders] done: scanned=${reminders.scanned} delivered=${reminders.delivered} ` +
      `skipped=${reminders.skipped} deactivated=${reminders.deactivated} failed=${reminders.failed}`,
  );
  failed += reminders.failed;

  await mongoose.disconnect();

  if (failed > 0) {
    process.exitCode = 1;
  }
};

main().catch(async (err: unknown) => {
  console.error("[scheduler] run failed:", err instanceof Error ? err.message : err);
  await mongoose.disconnect().catch(() => undefined);
  process.exit(1);
});