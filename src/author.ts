import { readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import type { Settings } from "./config.js";
import { writeJson } from "./json.js";
import { execute, processEnv, requireSuccess } from "./process.js";

export async function askModel<S extends z.ZodType>(schema: S, { config, cwd, temp, prompt, timeoutMs }: {
  config: Settings;
  cwd: string;
  temp: string;
  prompt: string;
  timeoutMs: number;
}): Promise<z.output<S>> {
  if (config.proposer.kind === "command") {
    const result = await execute({ command: config.proposer.command, cwd, timeoutMs, input: prompt });
    return schema.parse(JSON.parse(requireSuccess(result, "proposer")));
  }
  const schemaPath = join(temp, "proposal-schema.json");
  const responsePath = join(temp, "proposal-response.json");
  await writeJson(schemaPath, z.toJSONSchema(schema));
  await rm(responsePath, { force: true });
  const model = config.proposer.model ? ["--model", config.proposer.model] : [];
  const env = { ...processEnv };
  for (const key of ["HOME", "USER", "LOGNAME", "CODEX_HOME", "OPENAI_API_KEY"]) env[key] = process.env[key];
  const result = await execute({
    command: ["codex", "--ask-for-approval", "never", "exec", "--ignore-user-config", "--ignore-rules",
      "--ephemeral", "--sandbox", "read-only", "--skip-git-repo-check", "--color", "never",
      "--output-schema", schemaPath, "--output-last-message", responsePath, ...model, "-"],
    cwd, env, timeoutMs, input: prompt,
  });
  requireSuccess(result, "Codex");
  return schema.parse(JSON.parse(await readFile(responsePath, "utf8")));
}
