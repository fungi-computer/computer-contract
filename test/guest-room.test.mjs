import { Buffer } from "node:buffer";
import assert from "node:assert/strict";
import * as contract from "../dist/index.js";

assert.equal(contract.conversationUserCapability, "conversation-user-v1");
assert.equal(
  contract.conversationUserUnsupportedMessage,
  "This Computer needs an update before outsiders can use tools.",
);
const common = {
  version: 1,
  requestId: "request",
  sessionId: "visitor-session",
  generation: 1,
  turn: 1,
};
for (const action of ["finish", "close"]) {
  const input = { ...common, action };
  assert.deepEqual(contract.conversationRunInputSchema.parse(input), input);
}
const run = {
  ...common,
  action: "run",
  command: "id; rg fern /srv/fungi-public",
};
assert.deepEqual(contract.conversationRunInputSchema.parse(run), run);
for (const input of [
  { ...run, uid: 0 },
  { ...run, computerId: "home" },
  { ...run, env: { PATH: "/home" } },
  { ...run, turn: 0 },
  { ...run, generation: "1" },
  { ...run, generation: 0 },
  { ...run, generation: 1.5 },
  { ...run, generation: Number.MAX_SAFE_INTEGER + 1 },
  { ...run, version: 0 },
  { ...run, sessionId: "x".repeat(129) },
  { ...run, command: "🌿".repeat(64 * 1024) },
  { ...run, command: "echo a\0b" },
  { ...run, stdin: "not base64" },
  { ...common, action: "append-note", text: "not in first release" },
]) {
  assert.equal(
    contract.conversationRunInputSchema.safeParse(input).success,
    false,
  );
}
for (const code of [
  "unsupported",
  "denied",
  "closed",
  "conflict",
  "limit",
  "unavailable",
]) {
  const result = { kind: "refused", code };
  assert.deepEqual(contract.conversationRunResultSchema.parse(result), result);
}
assert.equal(
  contract.conversationRunResultSchema.safeParse({
    kind: "refused",
    code: "notes_full",
  }).success,
  false,
);
const result = {
  kind: "result",
  exitCode: 0,
  stdout: "fern\n",
  stderr: "",
  truncated: false,
  timedOut: false,
  freshRoom: true,
};
assert.deepEqual(contract.conversationRunResultSchema.parse(result), result);
assert.equal(
  contract.conversationRunResultSchema.safeParse({
    ...result,
    stdout: "a".repeat(256 * 1024),
    stderr: "one more byte",
  }).success,
  false,
);
assert.deepEqual(contract.conversationRunResultSchema.parse({ kind: "ok" }), {
  kind: "ok",
});
const decoded = new globalThis.TextDecoder().decode(
  new Uint8Array(100_000).fill(255),
);
const bounded = contract.boundConversationOutput(decoded, "stderr");
assert.equal(bounded.truncated, true);
assert.ok(
  new globalThis.TextEncoder().encode(bounded.stdout + bounded.stderr)
    .byteLength <= contract.conversationUserLimits.outputBytes,
);
assert.equal(
  contract.conversationRunResultSchema.safeParse({ ...result, ...bounded })
    .success,
  true,
);
const fullStdin = Buffer.alloc(contract.conversationUserLimits.stdinBytes);
assert.equal(
  contract.conversationRunInputSchema.safeParse({
    ...run,
    stdin: fullStdin.toString("base64"),
  }).success,
  true,
);
assert.equal(
  contract.conversationRunInputSchema.safeParse({
    ...run,
    stdin: Buffer.alloc(
      contract.conversationUserLimits.stdinBytes + 1,
    ).toString("base64"),
  }).success,
  false,
);
