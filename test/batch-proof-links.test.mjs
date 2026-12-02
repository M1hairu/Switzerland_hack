import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const html = readFileSync(new URL("../web/index.html", import.meta.url), "utf8");
const script = html.slice(html.indexOf("<script>") + "<script>".length, html.indexOf("async function loadBoard()"));
const batches = [
  { index: 0, status: "finalized" },
  { index: 8, status: "finalized" },
  { index: 8, status: "rejected" },
  { index: 9, status: "finalized" },
];

async function renderBatches(rollupId) {
  const elements = new Map();
  const overview = { rollupId, rollup: {}, bond: {}, inbox: {}, counts: {}, batches, events: [], accounts: [], parties: [] };
  await vm.runInNewContext(`${script}\nloadOverview()`, {
    document: {
      getElementById(id) {
        if (!elements.has(id)) elements.set(id, {});
        return elements.get(id);
      },
    },
    fetch: async () => ({ json: async () => overview }),
    matchMedia: () => ({ matches: false }),
  });
  return elements.get("batches").innerHTML;
}

test("the dashboard links each available bundle from only its final batch row", async () => {
  const rows = [...(await renderBatches("bergwacht-1")).matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/g)].map((match) => match[1]);
  const links = rows.map((row) => row.match(/href="([^"]+)"/)?.[1]);
  assert.deepEqual(links, [
    undefined,
    undefined,
    "/verify.html?file=proof-bundle-bergwacht-1-batch8.json",
    "/verify.html?file=proof-bundle-bergwacht-1-batch0.json",
  ]);
  for (const link of links.filter(Boolean)) {
    const filename = new URL(link, "https://example.test").searchParams.get("file");
    const bundle = JSON.parse(readFileSync(new URL(`../evidence/${filename}`, import.meta.url), "utf8"));
    assert.equal(filename, `proof-bundle-${bundle.rollupId}-batch${bundle.batchIndex}.json`);
  }
  assert.doesNotMatch(await renderBatches("another-rollup"), /href=/);
});
