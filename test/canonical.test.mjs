import { test } from "node:test";
import assert from "node:assert/strict";
import { canonical } from "../src/sealed.mjs";

test("canonical sorts object keys and keeps array order", () => {
  assert.equal(canonical({ b: 1, a: 2 }), canonical({ a: 2, b: 1 }));
  assert.equal(canonical({ b: 1, a: 2 }), '{"a":2,"b":1}');
  assert.equal(
    canonical({ z: { d: 1, b: [3, 1] }, a: "x" }),
    '{"a":"x","z":{"b":[3,1],"d":1}}',
  );
  assert.equal(canonical([1, { b: true, a: null }]), '[1,{"a":null,"b":true}]');
  assert.equal(canonical({ a: -1.5, b: 0, c: false }), '{"a":-1.5,"b":0,"c":false}');
  assert.equal(canonical({ 'a"b': "say \"hi\"\n" }), '{"a\\"b":"say \\"hi\\"\\n"}');
  assert.equal(canonical({}), "{}");
  assert.equal(canonical([]), "[]");
  const shared = { n: 0 };
  assert.equal(canonical({ y: shared, x: shared }), '{"x":{"n":0},"y":{"n":0}}');
});

test("canonical throws TypeError on undefined, bigint, non-finite numbers and cycles", () => {
  assert.throws(() => canonical(undefined), TypeError);
  assert.throws(() => canonical({ a: undefined }), TypeError);
  assert.throws(() => canonical({ a: 1, b: undefined }), TypeError);
  assert.throws(() => canonical([undefined]), TypeError);
  assert.throws(() => canonical([1, , 2]), TypeError);
  assert.throws(() => canonical(1n), (err) => err instanceof TypeError && err.message === "canonical: bigint");
  assert.throws(() => canonical({ a: 1n }), (err) => err instanceof TypeError && err.message === "canonical: bigint");
  assert.throws(() => canonical([1n]), (err) => err instanceof TypeError && err.message === "canonical: bigint");
  assert.throws(() => canonical(NaN), TypeError);
  assert.throws(() => canonical({ a: NaN }), TypeError);
  assert.throws(() => canonical([NaN]), TypeError);
  assert.throws(() => canonical(Infinity), TypeError);
  assert.throws(() => canonical(-Infinity), TypeError);
  assert.throws(() => canonical({ a: Infinity, b: -Infinity }), TypeError);
  const obj = { a: 1 };
  obj.self = obj;
  assert.throws(() => canonical(obj), TypeError);
  const arr = [1];
  arr.push(arr);
  assert.throws(() => canonical(arr), TypeError);
  const outer = { child: { n: 1 } };
  outer.child.up = outer;
  assert.throws(() => canonical(outer), TypeError);
});
