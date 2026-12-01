import { test } from "node:test";
import assert from "node:assert/strict";
import { waiting } from "../src/censorship.mjs";

// Distinct from the whole-inbox escape hatch: one account can sit unconsumed past N blocks
// while another account's post is still fresh. `waiting` names only the accounts that waited.

test("one poster past N alarms; a fresh poster does not", () => {
  const rows = waiting({
    posts: [
      { poster: "ana", height: 1000, consumed: false },
      { poster: "ben", height: 1190, consumed: false },
    ],
    nowHeight: 1200,
    maxWait: 120,
  });
  assert.deepEqual(rows, [{ poster: "ana", height: 1000, waited: 200 }]);
});

test("maxWait 0: any unconsumed post from an earlier height alarms; the current height does not", () => {
  const rows = waiting({
    posts: [
      { poster: "ana", height: 9, consumed: false },
      { poster: "ben", height: 10, consumed: false },
    ],
    nowHeight: 10,
    maxWait: 0,
  });
  assert.deepEqual(rows, [{ poster: "ana", height: 9, waited: 1 }]);
});

test("a consumed post never alarms, however old", () => {
  assert.deepEqual(waiting({
    posts: [
      { poster: "ana", height: 1, consumed: true },
      { poster: "ben", height: 50, consumed: false },
    ],
    nowHeight: 100,
    maxWait: 10,
  }), [{ poster: "ben", height: 50, waited: 50 }]);
});

test("one row per poster, and it is the oldest unconsumed height past the limit", () => {
  const rows = waiting({
    posts: [
      { poster: "ben", height: 70, consumed: false },
      { poster: "ben", height: 55, consumed: false },
      { poster: "ana", height: 80, consumed: false },
      { poster: "ana", height: 40, consumed: false },
      { poster: "ana", height: 10, consumed: true },
    ],
    nowHeight: 100,
    maxWait: 10,
  });
  assert.deepEqual(rows, [
    { poster: "ana", height: 40, waited: 60 },
    { poster: "ben", height: 55, waited: 45 },
  ]);
});

test("exactly maxWait blocks is not yet an alarm; one block past is", () => {
  const at = waiting({
    posts: [{ poster: "ana", height: 90, consumed: false }],
    nowHeight: 100,
    maxWait: 10,
  });
  const past = waiting({
    posts: [{ poster: "ana", height: 89, consumed: false }],
    nowHeight: 100,
    maxWait: 10,
  });
  assert.deepEqual(at, []);
  assert.deepEqual(past, [{ poster: "ana", height: 89, waited: 11 }]);
});

test("nothing unconsumed past the limit: no rows", () => {
  assert.deepEqual(waiting({
    posts: [
      { poster: "ana", height: 195, consumed: false },
      { poster: "ben", height: 200, consumed: false },
    ],
    nowHeight: 200,
    maxWait: 10,
  }), []);
  assert.deepEqual(waiting({ posts: [], nowHeight: 200, maxWait: 10 }), []);
});
