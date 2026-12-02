// Public dashboard projection (#71): an opened body, a memo, a creditor ref, or a Travel Rule
// person must not leave the auditor view. The auditor projection is the rows unchanged.

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { publicInbox, auditorInbox } from "../src/public-inbox.mjs";

process.env.BERGWACHT_DIR = mkdtempSync(path.join(tmpdir(), "bw-pub-inbox-"));

const MEMO = "12 × Gruyère AOP — vault note";
const REF = "RF18539007547034";
const FAMILY = "Alpenrose";
const GIVEN = "Anneliese";
const LEGAL = "Ben's Fromagerie GmbH";
const OPEN_ERR = "decapsulation refused the ciphertext";
const SECRETS = [MEMO, REF, FAMILY, GIVEN, LEGAL, OPEN_ERR];

const person = () => ({
  o: { f: FAMILY, g: GIVEN, c: "CH", a: "qor1ana" },
  b: { n: LEGAL, l: "5493001KJTIIGC8Y1R12", c: "CH", a: "qor1ben" },
});

function fixture() {
  return [
    {
      seq: 7,
      height: 1200,
      type: "sealed",
      txHash: "ab".repeat(32),
      tail: "cafebabe",
      recipients: ["ana", "ben", "auditor"],
      size: 5412,
      settled: true,
      bound: true,
      unboundReason: null,
      poster: "qor1payer",
      posterRole: "ana",
      opened: {
        memo: MEMO,
        ref: REF,
        payer: "ana",
        payee: "ben",
        amount: "30000",
        kind: "transfer",
        valid: true,
        checks: { amountMatches: true },
        tr: person(),
      },
      openError: OPEN_ERR,
      memo: MEMO,
      ref: REF,
      tr: person(),
      flat: { f: FAMILY, g: GIVEN, n: LEGAL, c: "CH" },
      extra: { note: "ciphertext only", memo: MEMO },
      aliases: [{ ref: REF, ok: true }],
    },
    {
      seq: 8,
      type: "l2",
      amount: "30000",
      nonce: "1",
      kind: "transfer",
      from: "ana",
      toOwner: "ben",
      txHash: "cd".repeat(32),
      sealed: true,
      executed: true,
    },
  ];
}

function stripped() {
  const [sealed, l2] = fixture();
  return [
    {
      seq: sealed.seq,
      height: sealed.height,
      type: sealed.type,
      txHash: sealed.txHash,
      tail: sealed.tail,
      recipients: sealed.recipients,
      size: sealed.size,
      settled: sealed.settled,
      bound: sealed.bound,
      unboundReason: sealed.unboundReason,
      poster: sealed.poster,
      posterRole: sealed.posterRole,
      tr: {},
      flat: { c: "CH" },
      extra: { note: "ciphertext only" },
      aliases: [{ ok: true }],
    },
    l2,
  ];
}

test("public inbox drops opened bodies, memos, refs and Travel Rule names", () => {
  const rows = fixture();
  const pub = publicInbox(rows);
  assert.deepEqual(pub, stripped());
  const dumped = JSON.stringify(pub);
  for (const secret of SECRETS) assert.equal(dumped.includes(secret), false, secret);
  assert.equal(rows[0].opened.memo, MEMO);
  assert.equal(rows[0].opened.tr.o.f, FAMILY);
  assert.equal(rows[0].opened.tr.b.n, LEGAL);
  assert.equal(rows[0].tr.o.g, GIVEN);
  assert.equal(rows[0].openError, OPEN_ERR);
});

test("auditor inbox returns the same rows, opened memo and Travel Rule name included", () => {
  const rows = fixture();
  const aud = auditorInbox(rows);
  assert.equal(aud, rows);
  assert.equal(aud[0].opened.memo, MEMO);
  assert.equal(aud[0].opened.ref, REF);
  assert.equal(aud[0].opened.tr.o.f, FAMILY);
  assert.equal(aud[0].opened.tr.o.g, GIVEN);
  assert.equal(aud[0].opened.tr.b.n, LEGAL);
  assert.equal(aud[0].openError, OPEN_ERR);
});

test("only the public branch of the inbox view is stripped", async () => {
  const { inboxRows } = await import("../src/server.mjs");
  const rows = fixture();
  assert.deepEqual(inboxRows("public", rows), stripped());
  assert.deepEqual(inboxRows("other", rows), stripped());
  assert.equal(inboxRows("auditor", rows), rows);
  assert.equal(rows[0].opened.memo, MEMO);
  assert.equal(rows[0].opened.tr.b.n, LEGAL);
});
