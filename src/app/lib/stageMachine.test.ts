import assert from "node:assert/strict";
import test from "node:test";

import { initialStageState, stageDirection, stageReducer, type StageState } from "./stageMachine.ts";

type K = "credentials" | "code" | "other";
const start = (): StageState<K, string> => initialStageState<K, string>("credentials", "forward");
const request = (state: StageState<K, string>, target: K, direction = "forward", immediate = false) => stageReducer(state, { type: "request", target, direction, immediate });

test("a stage change is exit -> swap -> enter -> idle, in that order", () => {
  let state = start();
  assert.equal(state.phase, "idle");
  state = request(state, "code");
  assert.deepEqual([state.shown, state.target, state.phase], ["credentials", "code", "exiting"], "the current stage stays shown while it exits");
  state = stageReducer(state, { type: "exited" });
  assert.deepEqual([state.shown, state.target, state.phase], ["code", "code", "entering"], "the next stage mounts only after the exit finished");
  state = stageReducer(state, { type: "entered" });
  assert.deepEqual([state.shown, state.phase], ["code", "idle"]);
});

test("only one stage is ever shown: `shown` is a single value at every step", () => {
  let state = request(start(), "code");
  for (const action of [{ type: "exited" }, { type: "entered" }] as const) {
    assert.equal(typeof state.shown, "string");
    state = stageReducer(state, action);
  }
  assert.equal(state.shown, "code");
});

test("reverse: going back runs the same lifecycle with the back direction", () => {
  let state = request(request(start(), "code"), "code");
  state = stageReducer(stageReducer(state, { type: "exited" }), { type: "entered" });
  state = request(state, "credentials", "back");
  assert.deepEqual([state.shown, state.target, state.phase, state.direction], ["code", "credentials", "exiting", "back"]);
  state = stageReducer(state, { type: "exited" });
  assert.deepEqual([state.shown, state.phase, state.direction], ["credentials", "entering", "back"]);
});

test("reduced motion / no direction swaps immediately: no exit, no enter", () => {
  const state = request(start(), "code", "forward", true);
  assert.deepEqual([state.shown, state.target, state.phase], ["code", "code", "idle"]);
});

test("a request while exiting retargets it (last request wins); asking for the shown stage cancels the exit", () => {
  let state = request(start(), "code");
  state = request(state, "other");
  assert.deepEqual([state.shown, state.target, state.phase], ["credentials", "other", "exiting"]);
  state = stageReducer(state, { type: "exited" });
  assert.equal(state.shown, "other", "the latest request is what mounts");
  // cancel: back to the stage that never left
  let cancel = request(start(), "code");
  cancel = request(cancel, "credentials");
  assert.deepEqual([cancel.shown, cancel.phase], ["credentials", "idle"]);
});

test("a request while entering starts exiting the stage that just arrived", () => {
  let state = stageReducer(request(start(), "code"), { type: "exited" });
  state = request(state, "credentials", "back");
  assert.deepEqual([state.shown, state.target, state.phase], ["code", "credentials", "exiting"]);
});

test("stray completion events are ignored", () => {
  const idle = start();
  assert.equal(stageReducer(idle, { type: "exited" }), idle);
  assert.equal(stageReducer(idle, { type: "entered" }), idle);
  const exiting = request(start(), "code");
  assert.equal(stageReducer(exiting, { type: "entered" }), exiting, "an enter cannot finish an exit");
});

test("direction follows the flow order; unknown stages are forward", () => {
  const order = ["credentials", "code"] as const;
  assert.equal(stageDirection(order, "credentials", "code"), "forward");
  assert.equal(stageDirection(order, "code", "credentials"), "back");
  assert.equal(stageDirection(undefined, "code", "credentials"), "forward");
  assert.equal(stageDirection(order, "code", "other" as never), "forward");
});
