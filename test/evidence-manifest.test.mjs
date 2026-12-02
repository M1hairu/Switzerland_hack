// Directory sha256 manifest. Fixture is a temp dir: the repo's evidence/ is never read or written.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { check, manifest } from "../src/evidence-manifest.mjs";

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
// echo -n hello | sha256sum
const HELLO = "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824";

function fixture() {
  const dir = mkdtempSync(path.join(tmpdir(), "bw-evidence-manifest-"));
  return dir;
}

test("manifest lists regular files by relative path, sorted, sha256 of the bytes", () => {
  const dir = fixture();
  try {
    writeFileSync(path.join(dir, "b.txt"), "world");
    writeFileSync(path.join(dir, "a.txt"), "hello");
    mkdirSync(path.join(dir, "sub"));
    writeFileSync(path.join(dir, "sub", "c.txt"), "c");
    // not a regular file: a symlink must not be hashed (and must not be followed)
    symlinkSync("a.txt", path.join(dir, "link.txt"));
    const raw = Buffer.from([0xff, 0x00, 0xfe]);
    writeFileSync(path.join(dir, "sub", "bin.dat"), raw);
    // the manifest file itself is not an entry, or writing it would change the list
    writeFileSync(path.join(dir, "MANIFEST.json"), "{\"not\":\"hashed\"}");
    // a nested file of the same name is evidence, not the manifest
    writeFileSync(path.join(dir, "sub", "MANIFEST.json"), "nested");

    const got = manifest(dir);
    assert.deepEqual(got.map((e) => e.path), [
      "a.txt", "b.txt", "sub/MANIFEST.json", "sub/bin.dat", "sub/c.txt",
    ]);
    assert.equal(got.find((e) => e.path === "a.txt").sha256, HELLO);
    assert.equal(got.find((e) => e.path === "a.txt").sha256, sha256("hello"));
    assert.equal(got.find((e) => e.path === "b.txt").sha256, sha256("world"));
    assert.equal(got.find((e) => e.path === "sub/c.txt").sha256, sha256("c"));
    assert.equal(got.find((e) => e.path === "sub/bin.dat").sha256, sha256(raw));
    assert.equal(got.find((e) => e.path === "sub/MANIFEST.json").sha256, sha256("nested"));
    assert.equal(got.some((e) => e.path === "MANIFEST.json" || e.path === "link.txt"), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("check matches a manifest, including one passed out of order", () => {
  const dir = fixture();
  try {
    writeFileSync(path.join(dir, "a.txt"), "hello");
    writeFileSync(path.join(dir, "b.txt"), "world");
    const listed = manifest(dir);
    assert.equal(check(dir, listed), null);
    assert.equal(check(dir, [...listed].reverse()), null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a changed byte is the mismatch, and the earliest path wins", () => {
  const dir = fixture();
  try {
    writeFileSync(path.join(dir, "a.txt"), "hello");
    writeFileSync(path.join(dir, "b.txt"), "world");
    mkdirSync(path.join(dir, "sub"));
    writeFileSync(path.join(dir, "sub", "c.txt"), "c");
    const listed = manifest(dir);

    writeFileSync(path.join(dir, "b.txt"), "worlD");
    const one = check(dir, listed);
    assert.equal(one.path, "b.txt");
    assert.equal(one.reason, "changed");
    assert.equal(one.expected, sha256("world"));
    assert.equal(one.actual, sha256("worlD"));

    writeFileSync(path.join(dir, "a.txt"), "Hello");
    writeFileSync(path.join(dir, "sub", "c.txt"), "C");
    const first = check(dir, listed);
    assert.equal(first.path, "a.txt");
    assert.equal(first.reason, "changed");
    assert.notEqual(first.actual, first.expected);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a missing file and an extra file are mismatches, earliest path first", () => {
  const dir = fixture();
  try {
    writeFileSync(path.join(dir, "a.txt"), "hello");
    writeFileSync(path.join(dir, "m.txt"), "m");
    const listed = manifest(dir);

    rmSync(path.join(dir, "m.txt"));
    writeFileSync(path.join(dir, "z.txt"), "extra");
    const miss = check(dir, listed);
    assert.equal(miss.path, "m.txt");
    assert.equal(miss.reason, "missing");
    assert.equal(miss.expected, sha256("m"));

    writeFileSync(path.join(dir, "m.txt"), "m");
    const extra = check(dir, listed);
    assert.equal(extra.path, "z.txt");
    assert.equal(extra.reason, "extra");
    assert.equal(extra.actual, sha256("extra"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("an empty directory matches an empty manifest and nothing else", () => {
  const dir = fixture();
  try {
    assert.deepEqual(manifest(dir), []);
    assert.equal(check(dir, []), null);
    writeFileSync(path.join(dir, "a.txt"), "hello");
    const extra = check(dir, []);
    assert.equal(extra.path, "a.txt");
    assert.equal(extra.reason, "extra");
    assert.equal(extra.actual, HELLO);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
