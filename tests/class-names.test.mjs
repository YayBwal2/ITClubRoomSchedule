import { test } from "node:test";
import assert from "node:assert/strict";
import { load } from "./helpers/fake-app.mjs";

const N = await load("lib/class-names");

test("imported names lose the dates and times the lists already show", () => {
  const cases = {
    "Starting at (14.9.2026) DCBM B-31_L4 2nd Seme (CN), End of Feb 2027": "DCBM B-31 L4 2nd Seme (CN)",
    "Starting at (21.9.2026) DC B-10 L5 1st Seme (MAD) (9:00 AM to 1:30 PM), End of Feb 2027": "DC B-10 L5 1st Seme (MAD)",
    "Wolver_Final Year_ Batch 4 (May to Dec 2026) 9 am to 11:30 am": "Wolver Final Year Batch 4",
    "Term 28 IC Batch-43-01 SSE La Minn Phyu Sin (September to November)": "Term 28 IC Batch-43-01 SSE La Minn Phyu Sin",
    "BM Batch 46 - IBO (Only 5 Sep 2026)": "BM Batch 46 - IBO",
    "Only (5.11.2026) DCBM B-30 Sec(1) CSYS Exam Focus": "DCBM B-30 Sec(1) CSYS Exam Focus",
    "Starting at (2.10.2026) Korean Foundation (3 Months) (4 pm to 6 pm)": "Korean Foundation",
    "Starting at (19.6.2026) DCBM B-30 (Sec-2)_L4 1st Seme (CSYS), End of Nov 2026": "DCBM B-30 (Sec-2) L4 1st Seme (CSYS)",
    "BM B-47 (Stat) 12.10.26 (Monday) ( 9 AM to 12 PM)": "BM B-47 (Stat)",
    "MBA Batch 5 Self study (2:30 PM to 5PM) (13.10.2026 Only)": "MBA Batch 5 Self study",
  };
  for (const [title, expected] of Object.entries(cases)) assert.equal(N.shortClassName(title), expected, title);
});

test("ordinary names are left alone, and nothing is ever shortened to nothing", () => {
  assert.equal(N.shortClassName("Database Systems"), "Database Systems");
  assert.equal(N.shortClassName("DC (CN)"), "DC (CN)");
  assert.equal(N.shortClassName("(9:00 AM to 11:00 AM)"), "(9:00 AM to 11:00 AM)");
});
