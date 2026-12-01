import { test } from "node:test";
import assert from "node:assert/strict";
import { postedDataHash, bytesToHex } from "@qorechain/rdk";
import { recoverPayloadByHash } from "../src/inbox-hash.mjs";

test("recovers a nested base64 payload by data_hash", () => {
  const payload = new TextEncoder().encode("bergwacht-wrapped-post-fixture");
  const hash = bytesToHex(postedDataHash(payload));
  const b64 = Buffer.from(payload).toString("base64");
  const tx = {
    height: "1",
    tx: { body: { messages: [{ "@type": "/cosmos.authz.v1beta1.MsgExec", msgs: [{ data: b64 }] }] } },
  };
  const got = recoverPayloadByHash(tx, hash);
  assert.ok(got);
  assert.equal(bytesToHex(got), bytesToHex(payload));
});

test("returns undefined when no candidate matches", () => {
  assert.equal(recoverPayloadByHash({ tx: { body: {} } }, "ab".repeat(32)), undefined);
});
