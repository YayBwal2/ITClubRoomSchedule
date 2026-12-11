import { test } from "node:test";
import assert from "node:assert/strict";
import { summarizeFirewall, summarizeSsh } from "../ops/lib/security-log.mjs";

const NOW = Date.parse("2026-12-11T06:00:00Z");
const at = (minutesAgo) => new Date(NOW - minutesAgo * 60_000).toISOString().replace("Z", "+00:00");

test("firewall: counts the last day's blocks, ports and sources, and flags blocked outgoing traffic", () => {
  const ufw = (m, src, port, out = false) =>
    `${at(m)} host kernel: [UFW BLOCK] IN=${out ? "" : "eth0"} OUT=${out ? "eth0" : ""} MAC=x SRC=${src} DST=203.0.113.10 PROTO=TCP SPT=5 DPT=${port} WINDOW=1`;
  const s = summarizeFirewall([ufw(5, "1.1.1.1", 23), ufw(6, "1.1.1.1", 23), ufw(7, "2.2.2.2", 3389), ufw(2000, "3.3.3.3", 22), "garbage"], NOW);
  assert.equal(s.blocked, 3, "older than a day is left out");
  assert.equal(s.outgoing, 0);
  assert.deepEqual(s.topPorts[0], { port: 23, count: 2 });
  assert.deepEqual(s.topSources[0], { ip: "1.1.1.1", count: 2 });
  assert.equal(summarizeFirewall([ufw(1, "203.0.113.10", 25, true)], NOW).outgoing, 1);
});

test("SSH: failed guesses by source, and each sign-in with how it was done", () => {
  const ssh = (m, text) => `${at(m)} IT-Club-Project sshd[123]: ${text}`;
  // Oldest first, as in the real log.
  const s = summarizeSsh([
    ssh(3000, "Failed password for root from 9.9.9.9 port 22 ssh2"),
    ssh(9, "Failed password for root from 5.5.5.5 port 22 ssh2"),
    ssh(8, "Failed password for invalid user admin from 5.5.5.5 port 22 ssh2"),
    ssh(7, "Invalid user test from 6.6.6.6 port 4444"),
    ssh(6, "Accepted publickey for root from 7.7.7.7 port 5000 ssh2: ED25519 SHA256:abc"),
    ssh(5, "Accepted password for cfss from 8.8.8.8 port 5001 ssh2"),
  ], NOW);
  assert.equal(s.failed, 3);
  assert.deepEqual(s.topSources[0], { ip: "5.5.5.5", count: 2 });
  // Newest first.
  assert.deepEqual(s.signIns.map((x) => [x.method, x.user, x.ip]), [["password", "cfss", "8.8.8.8"], ["publickey", "root", "7.7.7.7"]]);
  assert.equal(s.passwordSignIns, 1);
});
