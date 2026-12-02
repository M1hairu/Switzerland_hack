import { test } from "node:test";
import assert from "node:assert/strict";
import { afterSlash } from "../src/bond-math.mjs";

test("two slashes of 1000 from a 1000 bond remain 0", () => {
  const out = afterSlash({ bondUqor: 1000n, slashUqor: 1000n, times: 2n });
  assert.equal(out.remaining, 0n);
  assert.equal(out.covered, false);
});

test("a slash larger than the bond stays 0 and is not covered", () => {
  const out = afterSlash({ bondUqor: 1000n, slashUqor: 1001n });
  assert.equal(out.remaining, 0n);
  assert.equal(out.covered, false);
});

test("an exact slash is covered and leaves 0", () => {
  const out = afterSlash({ bondUqor: 1000n, slashUqor: 1000n, times: 1n });
  assert.equal(out.remaining, 0n);
  assert.equal(out.covered, true);
});

test("a partial slash leaves the floored remainder and is covered", () => {
  const out = afterSlash({ bondUqor: 1000n, slashUqor: 250n, times: 2n });
  assert.equal(out.remaining, 500n);
  assert.equal(out.covered, true);
});

test("times defaults to one slash", () => {
  const out = afterSlash({ bondUqor: 1000n, slashUqor: 400n });
  assert.equal(out.remaining, 600n);
  assert.equal(out.covered, true);
});

test("a negative bond, slash, or times throws", () => {
  assert.throws(() => afterSlash({ bondUqor: -1n, slashUqor: 0n, times: 1n }), RangeError);
  assert.throws(() => afterSlash({ bondUqor: 1000n, slashUqor: -1n, times: 1n }), RangeError);
  assert.throws(() => afterSlash({ bondUqor: 1000n, slashUqor: 1n, times: -1n }), RangeError);
});
