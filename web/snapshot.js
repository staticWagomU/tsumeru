// Browser fixture run. Host paths and local VM names are omitted.
const snapshot = {
  runId: "152ed8c2-92f8-4692-a3b9-0eb688d73d39",
  state: "target-verified",
  scenario: "Click Load items and render the list",
  target: 65,
  metric: "click to rendered list in milliseconds",
  runner: "colima",
  platform: "arm64",
  stages: [
    {
      name: "Baseline",
      commit: "b04585f",
      samples: [180.6, 180.7, 179.3],
      reference: [181.9, 180.9, 182],
      median: 180.6,
      gain: 0.7,
    },
    {
      name: "Candidate 01",
      summary: "listItems() の先頭にある75 msの待機を削除",
      patch:
        'diff --git a/src/items.ts b/src/items.ts\nindex 469f4ac..87c0dd7 100644\n--- a/src/items.ts\n+++ b/src/items.ts\n@@ -1,6 +1,6 @@\n const delay = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));\n export async function listItems(): Promise<string[]> {\n-  await delay(75);\n+  \n   await delay(75);\n   return ["apple", "banana"];\n }\n',
      commit: "2ce2359",
      samples: [98, 96.8, 98.5],
      reference: [182, 180.2, 178.7],
      median: 98,
      gain: 46.2,
    },
    {
      name: "Candidate 02",
      summary: "listItems() に残っていた2回目の75 msの待機を削除",
      patch:
        'diff --git a/src/items.ts b/src/items.ts\nindex 87c0dd7..2e3c0a7 100644\n--- a/src/items.ts\n+++ b/src/items.ts\n@@ -1,6 +1,6 @@\n const delay = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));\n export async function listItems(): Promise<string[]> {\n   \n-  await delay(75);\n+  \n   return ["apple", "banana"];\n }\n',
      commit: "4cbee0e",
      samples: [31.6, 32.5, 30.6],
      reference: [97.1, 97.3, 97.1],
      median: 31.6,
      gain: 67.5,
    },
    {
      name: "Final",
      commit: "4cbee0e",
      samples: [29.1, 29, 30.3],
      reference: [180.3, 179, 179.3],
      median: 29.1,
      gain: 83.8,
    },
  ],
  vms: [
    {
      phase: "exploration",
      state: "disposed",
      bootMs: 22056.273,
      imageLoadMs: 12216.565792000005,
      disposeMs: 941.7368330000027,
    },
    {
      phase: "final",
      state: "disposed",
      bootMs: 22095.402000000002,
      imageLoadMs: 12271.420750000005,
      disposeMs: 826.393916999994,
    },
  ],
};
