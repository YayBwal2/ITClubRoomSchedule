import { test } from "node:test";
import assert from "node:assert/strict";
import { load, room } from "./helpers/fake-app.mjs";

const { getCampusTabs } = await load("lib/constants");
const tabs = (...campuses) =>
  getCampusTabs(campuses.map((campus, i) => room({ id: "r" + i, campus }))).map((c) => [c.name, c.status]);
const FIXED = [["U Wisara", "active"], ["Panchan Tower", "active"], ["Pyay Campus", "active"]];

test("Time City is closed until it has a room, then opens by itself", () => {
  assert.deepEqual(tabs("U Wisara"), [...FIXED, ["Time City Campus", "coming_soon"]]);
  assert.deepEqual(tabs("U Wisara", "Time City Campus"), [...FIXED, ["Time City Campus", "active"]]);
});

test("another spelling of Time City replaces the closed one", () => {
  for (const name of ["timecity", "Timecity Campus", "Time City"]) {
    assert.deepEqual(tabs(name), [...FIXED, [name, "active"]]);
  }
});

test("a brand new campus is offered as soon as it has a room", () => {
  assert.deepEqual(tabs("Mandalay", "Mandalay"), [...FIXED, ["Time City Campus", "coming_soon"], ["Mandalay", "active"]]);
});
