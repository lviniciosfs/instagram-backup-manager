import assert from "node:assert/strict";
import test from "node:test";

import { savedMoveDestination } from "../public/move-destination.js";

test("uses saved move destination without prompting again", () => {
  assert.equal(
    savedMoveDestination({ moveDestination: " /Users/lucas/Organized media/ " }),
    "/Users/lucas/Organized media/"
  );
});

test("prompts for destination when none has been saved", () => {
  assert.equal(savedMoveDestination({}), "");
  assert.equal(savedMoveDestination({ moveDestination: "   " }), "");
});
