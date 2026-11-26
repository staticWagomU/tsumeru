import { rename, writeFile } from "node:fs/promises";

export async function writeJson(path: string, value: unknown) {
  const temporary = path + ".tmp";
  await writeFile(temporary, JSON.stringify(value, null, 2) + "\n");
  await rename(temporary, path);
}
