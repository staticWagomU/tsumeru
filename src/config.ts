import { z } from "zod";

const command = z.tuple([z.string().min(1)], z.string());
const duration = z.number().int().min(1).max(2_147_483_647);
const positive = z.number().positive();
const sourcePath = z.string().regex(/^(?:[a-zA-Z0-9_-][a-zA-Z0-9_.-]*\/)*[a-zA-Z0-9_-][a-zA-Z0-9_.-]*\.(?:[cm]?ts|tsx)$/)
  .refine((path) => !/(?:^|\/)(?:tests?|__tests__|__fixtures__)(?:\/|$)|\.(?:test|spec|config|d)\./.test(path));

export const proposal = z.object({
  hypothesis: z.string().min(1).max(500),
  edits: z.array(z.object({ path: sourcePath, content: z.string().max(500_000) })).max(20),
});

export const measurement = z.object({
  primary: positive,
  secondary: z.record(z.string(), z.number()),
});

const task = z.object({ name: z.string().regex(/^[a-zA-Z0-9_-]+$/), command });
export const settings = z.strictObject({
  scenario: z.string().min(1),
  metric: z.string().min(1),
  target: positive,
  allowedFiles: z.array(sourcePath).min(1),
  checks: z.array(task).min(1),
  measure: command,
  diagnostics: z.array(task).default([]),
  secondaryMax: z.record(z.string(), z.number()).default({}),
  minImprovementPercent: z.number().min(0).lt(100).default(3),
  samples: z.number().int().min(3).max(21).default(5),
  maxCandidates: z.number().int().min(1).max(100),
  explorationTimeoutMs: duration,
  commandTimeoutMs: duration,
  finalTimeoutMs: duration,
  proposer: z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("codex"), model: z.string().min(1).optional() }),
    z.strictObject({ kind: z.literal("command"), command }),
  ]),
  release: z.strictObject({
    command,
    env: z.array(z.string().regex(/^[A-Z_][A-Z_0-9]*$/)).default([]),
    timeoutMs: duration,
  }).optional(),
}).superRefine((config, context) => {
  const names = [...config.checks, ...config.diagnostics].map(({ name }) => name);
  if (new Set(names).size !== names.length) context.addIssue({ code: "custom", message: "Check and diagnostic names must be unique" });
});

export const deployment = z.object({
  id: z.string().min(1),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
});

export type Settings = z.infer<typeof settings>;
export type Measurement = z.infer<typeof measurement>;
export type Deployment = z.infer<typeof deployment>;
