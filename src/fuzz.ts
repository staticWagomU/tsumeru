import { z } from "zod";
import type { CommandResult } from "./process.js";

const value = z.union([z.string().max(1000), z.number(), z.boolean(), z.null()]);
const summary = z.object({
  seed: z.number().int(), completed: z.number().int().nonnegative(),
  detail: z.string().min(1).max(1000).optional(),
  difference: z.object({ field: z.string().min(1).max(300), expected: value, actual: value }).optional(),
});

export function judgeFuzz(result: CommandResult, seed: number, cases: number) {
  if (result.stopped || result.signal) throw new Error("Fuzz runner interrupted: " + (result.stopped ?? result.signal));
  const report = summary.parse(JSON.parse(result.stdout.toString("utf8")));
  if (report.seed !== seed) throw new Error("Fuzz runner reported a different seed");
  if (result.code === 0 && report.completed === cases && !report.detail && !report.difference) {
    return { status: "passed" as const, completed: report.completed };
  }
  if (result.code === 1 && report.completed < cases && report.detail) {
    return { status: "mismatch" as const, completed: report.completed, detail: report.detail,
      ...(report.difference && { difference: report.difference }) };
  }
  throw new Error("Fuzz runner returned inconsistent case counts, detail or exit status");
}
