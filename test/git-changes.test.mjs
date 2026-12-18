import assert from "node:assert/strict";
import console from "node:console";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  symlinkSync,
  mkdtempSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import process from "node:process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  decodeGitChanges,
  gitChangesCommand,
  readGitChanges,
} from "../dist/index.js";

const root = mkdtempSync(join(tmpdir(), "git-changes-"));
const git = (...args) =>
  execFileSync("git", args, { cwd: root, stdio: "pipe" });
const run = (cwd) =>
  execFileSync("sh", ["-c", gitChangesCommand], {
    cwd,
    encoding: "utf8",
  });
try {
  assert.deepEqual(
    decodeGitChanges(run(tmpdir()), { path: "/", truncated: false }),
    {
      kind: "not_repository",
    },
  );
  // A machine without Git: a plain folder is still just a folder, and a
  // repository says why its changes cannot be read.
  const tools = mkdtempSync(join(tmpdir(), "no-git-"));
  const plain = join(root, "plain");
  const unread = join(root, "unread");
  mkdirSync(plain);
  mkdirSync(join(unread, ".git"), { recursive: true });
  mkdirSync(join(unread, "src"));
  symlinkSync(
    execFileSync("sh", ["-c", "command -v dirname"], {
      encoding: "utf8",
    }).trim(),
    join(tools, "dirname"),
  );
  const withoutGit = (cwd) =>
    decodeGitChanges(
      execFileSync("/bin/sh", ["-c", gitChangesCommand], {
        cwd,
        encoding: "utf8",
        env: { PATH: tools },
      }),
      { path: "/workspace", truncated: false },
    );
  assert.deepEqual(withoutGit(plain), { kind: "not_repository" });
  assert.deepEqual(withoutGit(join(unread, "src")), { kind: "git_missing" });
  for (const path of [tools, plain, unread])
    rmSync(path, { recursive: true, force: true });

  git("init", "-q", "-b", "main");
  // Nothing committed yet is an ordinary repository.
  const fresh = (stdout) => ({
    status: "completed",
    exitCode: 0,
    stdout,
    stderr: "",
    truncated: false,
  });
  assert.deepEqual(readGitChanges(fresh(run(root)), "/workspace"), {
    kind: "changes",
    root: "/workspace",
    branch: "main",
    files: [],
    patch: "",
    truncated: false,
  });
  writeFileSync(join(root, "first.txt"), "first\n");
  const unborn = readGitChanges(fresh(run(root)), "/workspace");
  assert.deepEqual(unborn.files, [{ path: "first.txt", status: "untracked" }]);
  assert.ok(unborn.patch.includes("+first"));
  rmSync(join(root, "first.txt"));
  assert.equal(readGitChanges(null, "/workspace"), undefined);
  assert.equal(
    readGitChanges({ ...fresh(""), status: "failed", exitCode: 1 }, "/"),
    undefined,
  );
  git("config", "user.email", "a@b.c");
  git("config", "user.name", "t");
  mkdirSync(join(root, "src"));
  writeFileSync(join(root, "src", "kept.txt"), "one\ntwo\n");
  writeFileSync(join(root, "gone.txt"), "bye\n");
  writeFileSync(join(root, "moved.txt"), "moving\nmoving\nmoving\n");
  git("add", ".");
  git("commit", "-q", "-m", "base");
  writeFileSync(join(root, "src", "kept.txt"), "one\nthree\n");
  rmSync(join(root, "gone.txt"));
  git("mv", "moved.txt", "renamed.txt");
  writeFileSync(join(root, "staged.txt"), "staged\n");
  git("add", "staged.txt");
  writeFileSync(join(root, "new file.txt"), "fresh\n");
  const decoded = decodeGitChanges(run(join(root, "src")), {
    path: "/work/src",
    truncated: false,
  });
  assert.equal(decoded.kind, "changes");
  assert.equal(decoded.root, "/work");
  // A local Computer may share one folder of a larger repository. What lies
  // above that folder is not on the Computer, so none of it is shown.
  assert.deepEqual(
    decodeGitChanges(run(join(root, "src")), {
      path: "/workspace",
      truncated: false,
    }),
    { kind: "not_repository" },
  );
  assert.equal(decoded.branch, "main");
  assert.deepEqual(
    Object.fromEntries(decoded.files.map((file) => [file.path, file.status])),
    {
      "src/kept.txt": "modified",
      "gone.txt": "deleted",
      "renamed.txt": "renamed",
      "staged.txt": "added",
      "new file.txt": "untracked",
    },
  );
  assert.equal(
    decoded.files.find((file) => file.status === "renamed").renamedFrom,
    "moved.txt",
  );
  for (const heading of [
    "diff --git a/src/kept.txt b/src/kept.txt",
    "diff --git a/gone.txt b/gone.txt",
    "diff --git a/staged.txt b/staged.txt",
    "diff --git a/new file.txt b/new file.txt",
  ])
    assert.ok(decoded.patch.includes(heading), heading);
  assert.ok(decoded.patch.includes("+fresh"));
  assert.equal(decoded.truncated, false);
  assert.throws(() =>
    decodeGitChanges("nonsense", { path: "/", truncated: false }),
  );

  // Anyone who can write files can write a repository's config, attributes
  // and the home Git config. A Changes read is not a command: no driver from
  // any of those sources may run.
  const ran = join(root, "driver-ran");
  const home = join(root, "home");
  mkdirSync(home);
  const driver = `touch '${ran}'; cat`;
  git("config", "filter.planted.clean", driver);
  git("config", "filter.planted.process", `touch '${ran}'`);
  git("config", "filter.planted.required", "true");
  git("config", "diff.planted.command", driver);
  git("config", "core.fsmonitor", driver);
  writeFileSync(
    join(home, ".gitconfig"),
    `[filter "home"]\n\tclean = ${driver}\n[core]\n\tattributesFile = ${join(home, "attributes")}\n`,
  );
  writeFileSync(join(home, "attributes"), "* filter=home\n");
  writeFileSync(
    join(root, ".gitattributes"),
    "* filter=planted diff=planted\n",
  );
  mkdirSync(join(root, ".git", "info"), { recursive: true });
  writeFileSync(join(root, ".git", "info", "attributes"), "* filter=planted\n");
  writeFileSync(join(root, "src", "kept.txt"), "one\nfour\n");
  const planted = execFileSync("sh", ["-c", gitChangesCommand], {
    cwd: root,
    encoding: "utf8",
    env: { ...process.env, HOME: home, XDG_CONFIG_HOME: join(home, ".config") },
  });
  assert.equal(existsSync(ran), false, "a planted Git driver ran");
  const read = decodeGitChanges(planted, { path: "/work", truncated: false });
  assert.equal(read.kind, "changes");
  assert.equal(read.branch, "main");
  assert.equal(
    read.files.find((file) => file.path === "src/kept.txt")?.status,
    "modified",
  );
  assert.ok(read.patch.includes("+four"));
  assert.ok(read.patch.includes("+fresh"));

  // The repository's line-ending settings and split index still apply: a
  // CRLF checkout whose files were only touched shows no changes, and an
  // edit under a split index is still read.
  const crlf = join(root, "crlf");
  mkdirSync(crlf);
  const inCrlf = (...args) =>
    execFileSync("git", args, { cwd: crlf, stdio: "pipe" });
  inCrlf("init", "-q", "-b", "main");
  inCrlf("config", "user.email", "a@b.c");
  inCrlf("config", "user.name", "t");
  inCrlf("config", "core.autocrlf", "true");
  writeFileSync(join(crlf, "dos.txt"), "one\r\ntwo\r\n");
  writeFileSync(join(crlf, "split.txt"), "before\n");
  inCrlf("add", ".");
  inCrlf("commit", "-q", "-m", "base");
  inCrlf("update-index", "--split-index");
  const later = new Date(Date.now() + 5_000);
  utimesSync(join(crlf, "dos.txt"), later, later);
  writeFileSync(join(crlf, "split.txt"), "after\n");
  const settings = decodeGitChanges(run(crlf), {
    path: "/crlf",
    truncated: false,
  });
  assert.equal(settings.kind, "changes");
  assert.deepEqual(settings.files, [{ path: "split.txt", status: "modified" }]);
  assert.ok(settings.patch.includes("+after"));
  // A change set too large for the output budget is cut inside the status
  // list, before the patch: it reads as a cut list, not as malformed output.
  const crowd = join(root, "crowd");
  mkdirSync(crowd);
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: crowd });
  for (let n = 0; n < 3_000; n += 1)
    writeFileSync(
      join(crowd, `a-long-untracked-file-name-${String(n)}.txt`),
      "x",
    );
  const whole = run(crowd);
  const budget = 64 * 1024;
  assert.ok(whole.length > budget);
  const cut = decodeGitChanges(whole.slice(0, budget), {
    path: "/crowd",
    truncated: true,
  });
  assert.equal(cut.kind, "changes");
  assert.equal(cut.truncated, true);
  assert.equal(cut.patch, "");
  assert.ok(cut.files.length > 0);
  assert.throws(() =>
    decodeGitChanges(whole.slice(0, budget), {
      path: "/crowd",
      truncated: false,
    }),
  );
  console.log("git changes decoder ok");
  // A shared folder inside the machine owner's own repository: Git never
  // looks above the folder, so the repository above it is never read.
  const shared = join(root, "shared-folder");
  mkdirSync(join(shared, "inner"), { recursive: true });
  const inShared = (cwd) =>
    execFileSync("sh", ["-c", gitChangesCommand], {
      cwd,
      encoding: "utf8",
      env: { ...process.env, MOUNT_POINT: shared },
    });
  assert.ok(
    inShared(join(shared, "inner")).startsWith("fungi:not-repository\0"),
    "Git read the repository above the shared folder",
  );
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: shared });
  assert.ok(
    inShared(join(shared, "inner")).startsWith("fungi:repository\0"),
    "a repository at the shared folder is still read",
  );
} finally {
  rmSync(root, { recursive: true, force: true });
}
