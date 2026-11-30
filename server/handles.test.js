import test from "node:test";
import assert from "node:assert/strict";
import { normalizeHandle, isValidHandle, deriveHandle, clerkHandleAction } from "./handles.js";

test("normalizeHandle strips @ and lowercases", () => {
  assert.equal(normalizeHandle(" @Emma_1 "), "emma_1");
  assert.equal(normalizeHandle(null), "");
});

test("isValidHandle", () => {
  for (const ok of ["emma", "a_b-c", "x".repeat(20)]) assert.ok(isValidHandle(ok), ok);
  for (const bad of ["abc", "x".repeat(21), "em.ma", "Emma", "em ma", "", null]) assert.ok(!isValidHandle(bad), String(bad));
});

test("deriveHandle maps spaces and drops symbols", () => {
  assert.equal(deriveHandle("Cool Cat-99!", () => false), "cool_cat-99");
  assert.equal(deriveHandle("a  -  b c d", () => false), "a_b_c_d");
});

test("deriveHandle pads short names", () => {
  assert.equal(deriveHandle("ab", () => false), "user_ab");
  assert.equal(deriveHandle("!!", () => false), "user");
});

test("deriveHandle suffixes collisions within 20", () => {
  const taken = new Set(["emma", "emma2"]);
  assert.equal(deriveHandle("Emma", h => taken.has(h)), "emma3");
  const long = "a".repeat(20);
  assert.equal(deriveHandle(long, h => h === long), "a".repeat(19) + "2");
  assert.equal(deriveHandle("", h => h === "user"), "user2");
});

test("clerkHandleAction", () => {
  assert.equal(clerkHandleAction({ clerkHandle: null, email: "a", holder: null }), "none");
  assert.equal(clerkHandleAction({ clerkHandle: "ab", email: "a", holder: null }), "none");
  assert.equal(clerkHandleAction({ clerkHandle: "emma", email: "a", holder: { email: "a", confirmed: 1 } }), "same");
  assert.equal(clerkHandleAction({ clerkHandle: "emma", email: "a", holder: null }), "take");
  assert.equal(clerkHandleAction({ clerkHandle: "emma", email: "a", holder: { email: "b", confirmed: 0 } }), "reassign");
  assert.equal(clerkHandleAction({ clerkHandle: "emma", email: "a", holder: { email: "b", confirmed: 1 } }), "conflict");
});
