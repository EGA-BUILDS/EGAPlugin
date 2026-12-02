import { execFileSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildCatalog } from "../scripts/build-skills";
import { checkUpstreams } from "../scripts/check-upstreams";
import { findBase, importSkill, recoverCatalog, updateSkill } from "../scripts/skill-manage";
import { readSkillSources } from "../scripts/skill-sources";

const repository = "https://github.com/example/upstream.git";
const name = "example";
const skill = "packages/example";
const instructions =
  "---\nname: example\ndescription: A public test skill.\n---\n\nFollow the examples.\n";
const notes = "Upstream heading\n\nUnchanged middle\n\nLocal footer\n";

let fixture: string;
let checkout: string;
let bare: string;
let root: string;
let base: string;

function git(cwd: string, ...args: string[]) {
  return execFileSync(
    "git",
    [
      "-c",
      "core.hooksPath=/dev/null",
      "-c",
      "user.name=Fixture",
      "-c",
      "user.email=fixture@example.test",
      ...args,
    ],
    {
      cwd,
      encoding: "utf8",
      env: { PATH: process.env.PATH, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" },
      stdio: ["ignore", "pipe", "pipe"],
    }
  ).trim();
}
const local = () => bare;
const own = (file: string) => path.join(root, "skills", name, file);
const baseline = (file: string) => path.join(root, "upstream", name, file);
const remoteFile = (file: string) => path.join(checkout, skill, file);
const sources = () => readFile(path.join(root, "sources.json"), "utf8");

function commit(subject: string) {
  git(checkout, "add", "-A");
  git(checkout, "commit", "-m", subject);
  git(checkout, "push", "--quiet", bare, "main", "--tags");
  return git(checkout, "rev-parse", "HEAD");
}

function importExample(mode: "tracked" | "customized", sha = base) {
  return importSkill(
    root,
    {
      id: name,
      repo: repository,
      path: skill,
      mode,
      license: "MIT",
      notices: ["LICENSE"],
      commit: sha,
    },
    local
  );
}

beforeEach(async () => {
  fixture = await mkdtemp(path.join(tmpdir(), "ega-lifecycle-"));
  checkout = path.join(fixture, "checkout");
  bare = path.join(fixture, "upstream.git");
  root = path.join(fixture, "catalog");
  await mkdir(checkout);
  git(checkout, "init", "--initial-branch=main");
  git(fixture, "init", "--bare", "--initial-branch=main", bare);
  await mkdir(path.join(checkout, skill), { recursive: true });
  await mkdir(path.join(root, "skills"), { recursive: true });
  await writeFile(path.join(root, "sources.json"), "[]\n");
  await writeFile(
    path.join(root, "upstreams.json"),
    JSON.stringify([{ name, repository, branch: "main", skillsRoot: "packages" }])
  );
  await writeFile(remoteFile("SKILL.md"), instructions);
  await writeFile(remoteFile("LICENSE"), "Fixture notice\n");
  await writeFile(remoteFile("notes.md"), notes);
  await writeFile(remoteFile("extra.md"), "Initial extra\n");
  base = commit("Add example");
  git(checkout, "tag", "v1", base);
  git(checkout, "push", "--quiet", bare, "--tags");
});

afterEach(async () => {
  await rm(fixture, { recursive: true, force: true });
});

describe("check-upstreams", () => {
  it("discovers new skills, ignores unrelated changes, and reports updates and removal", async () => {
    expect(await checkUpstreams(root, local)).toEqual([
      { status: "new", repository: "https://github.com/example/upstream", path: skill, head: base },
    ]);
    await importExample("tracked");
    const sourceBefore = await sources();
    await writeFile(path.join(checkout, "unrelated.md"), "Not part of the skill\n");
    const unrelated = commit("Unrelated commit");
    expect(await checkUpstreams(root, local)).toEqual([
      expect.objectContaining({ status: "up-to-date", head: unrelated, commits: [] }),
    ]);

    await writeFile(remoteFile("notes.md"), notes + "New details\n");
    const next = commit("Improve example");
    expect(await checkUpstreams(root, local)).toEqual([
      expect.objectContaining({
        status: "updated",
        range: `${base}..${next}`,
        commits: [`${next} Improve example`],
        commitCount: 1,
        compareUrl: `https://github.com/example/upstream/compare/${base}...${next}`,
      }),
    ]);
    await rm(path.join(checkout, skill), { recursive: true });
    const end = commit("Remove example");
    expect(await checkUpstreams(root, local)).toEqual([
      expect.objectContaining({ status: "removed", head: end }),
    ]);
    expect(await sources()).toBe(sourceBefore);
    expect(await readFile(own("notes.md"), "utf8")).toBe(notes);
  });
});

describe("find-base", () => {
  it("recognizes the exact historical tree and its tag", async () => {
    await importExample("tracked");
    await writeFile(remoteFile("SKILL.md"), instructions.replace("Follow", "Review"));
    const head = commit("Change instructions");
    expect(
      await findBase(
        { local: path.dirname(own("SKILL.md")), repo: repository, path: skill, branch: "main" },
        local
      )
    ).toMatchObject({
      commit: base,
      match: "exact-tree",
      tags: ["v1"],
      range: `${base}..${head}`,
      diff: expect.stringContaining("SKILL.md"),
    });
  });

  it("uses exact instructions or ranks edited trees by the smallest diff", async () => {
    await importExample("customized");
    await writeFile(
      remoteFile("SKILL.md"),
      instructions.replace("Follow the examples.", "Replacement instructions.")
    );
    await writeFile(remoteFile("notes.md"), "Replacement notes\n");
    commit("Replace example");
    const options = { local: path.dirname(own("SKILL.md")), repo: repository, path: skill };
    await writeFile(own("notes.md"), notes + "Local edit\n");
    expect(await findBase(options, local)).toMatchObject({ commit: base, match: "exact-skill" });
    await writeFile(own("SKILL.md"), instructions + "Local instructions\n");
    expect(await findBase(options, local)).toMatchObject({ commit: base, match: "closest" });
  });

  it("skips unsupported revisions such as symlinks and still finds an earlier match", async () => {
    await importExample("tracked");
    git(
      checkout,
      "update-index",
      "--add",
      "--cacheinfo",
      "120000," +
        git(checkout, "rev-parse", "HEAD:packages/example/LICENSE") +
        ",packages/example/link"
    );
    git(checkout, "commit", "-m", "Add symlink");
    git(checkout, "push", "--quiet", bare, "main");
    const badHead = git(checkout, "rev-parse", "HEAD");
    const result = await findBase(
      { local: path.dirname(own("SKILL.md")), repo: repository, path: skill, branch: "main" },
      local
    );
    expect(result).toMatchObject({
      commit: base,
      match: "exact-tree",
      skipped: [{ commit: badHead, reason: expect.stringContaining("Unsupported upstream tree") }],
    });
  });

  it("reports skipped symlinked SKILL.md revisions when no valid history matches", async () => {
    const symlinkSkill = "packages/symlink-only";
    const localDir = path.join(fixture, "local-symlink-only");
    await mkdir(localDir, { recursive: true });
    await writeFile(path.join(localDir, "SKILL.md"), instructions);
    git(
      checkout,
      "update-index",
      "--add",
      "--cacheinfo",
      "120000," +
        git(checkout, "rev-parse", "HEAD:packages/example/LICENSE") +
        `,${symlinkSkill}/SKILL.md`
    );
    git(checkout, "commit", "-m", "Add symlinked SKILL.md");
    git(checkout, "push", "--quiet", bare, "main");
    const badCommit = git(checkout, "rev-parse", "HEAD");
    await expect(
      findBase({ local: localDir, repo: repository, path: symlinkSkill, branch: "main" }, local)
    ).rejects.toThrow(new RegExp(`${badCommit}: Unsupported SKILL\\.md tree entry`, "u"));
  });
});

describe("catalog import", () => {
  it("requires an explicit commit SHA for import", async () => {
    await expect(
      importSkill(
        root,
        {
          id: name,
          repo: repository,
          path: skill,
          mode: "tracked",
          license: "MIT",
          notices: ["LICENSE"],
        },
        local
      )
    ).rejects.toThrow();
  });
  it.each(["tracked", "customized"] as const)(
    "imports a %s skill at the selected SHA",
    async (mode) => {
      await writeFile(remoteFile("notes.md"), "Unreviewed head\n");
      commit("Modify notes");
      expect(await importExample(mode)).toEqual({ id: name, mode, commit: base });
      const source = (await readSkillSources(root)).get(name);
      expect(source).toMatchObject({
        mode,
        commit: base,
        baselineDigest: expect.stringMatching(/^sha256:/u),
      });
      expect(await readFile(own("notes.md"), "utf8")).toBe(notes);
      expect(await readFile(baseline("LICENSE"), "utf8")).toBe("Fixture notice\n");
      expect(
        (await buildCatalog({ skillsDir: path.join(root, "skills"), provenanceRoot: root })).skills
      ).toHaveLength(1);
    }
  );

  it("refuses to overwrite or follow an existing unregistered skill folder", async () => {
    const unrelated = path.join(fixture, "unrelated");
    await mkdir(unrelated);
    await symlink(unrelated, path.dirname(own("SKILL.md")));
    await expect(importExample("customized")).rejects.toMatchObject({ code: "EEXIST" });
    await expect(readFile(path.join(unrelated, "SKILL.md"))).rejects.toMatchObject({
      code: "ENOENT",
    });
    expect(await sources()).toBe("[]\n");
  });

  it("rejects symlinks and failed validation before publishing", async () => {
    git(
      checkout,
      "update-index",
      "--add",
      "--cacheinfo",
      "120000," +
        git(checkout, "rev-parse", "HEAD:packages/example/LICENSE") +
        ",packages/example/link"
    );
    git(checkout, "commit", "-m", "Add symlink");
    git(checkout, "push", "--quiet", bare, "main");
    await expect(importExample("tracked", git(checkout, "rev-parse", "HEAD"))).rejects.toThrow(
      "Unsupported upstream tree entry"
    );
    await expect(
      importSkill(
        root,
        {
          id: name,
          repo: repository,
          path: skill,
          mode: "tracked",
          license: "MIT",
          notices: ["MISSING"],
          commit: base,
        },
        local
      )
    ).rejects.toThrow("license or notice");
    expect(await sources()).toBe("[]\n");
    await expect(readFile(own("SKILL.md"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("imports and updates a skill using repo-root notices", async () => {
    const rootSkillPath = "packages/root-licensed";
    await mkdir(path.join(checkout, rootSkillPath), { recursive: true });
    await writeFile(path.join(checkout, "LICENSE"), "Root MIT License v1\n");
    await writeFile(
      path.join(checkout, rootSkillPath, "SKILL.md"),
      "---\nname: root-licensed\ndescription: Skill with root license.\n---\nBody.\n"
    );
    const first = commit("Add root-licensed skill");
    await importSkill(
      root,
      {
        id: "root-licensed",
        repo: repository,
        path: rootSkillPath,
        mode: "tracked",
        license: "MIT",
        notices: ["LICENSE"],
        rootNotices: ["LICENSE"],
        commit: first,
      },
      local
    );
    expect(await readFile(path.join(root, "skills", "root-licensed", "LICENSE"), "utf8")).toBe(
      "Root MIT License v1\n"
    );
    await writeFile(path.join(checkout, "LICENSE"), "Root MIT License v2\n");
    const second = commit("Update root license");
    expect(await updateSkill(root, { id: "root-licensed", commit: second }, local)).toMatchObject({
      applied: true,
    });
    expect(await readFile(path.join(root, "skills", "root-licensed", "LICENSE"), "utf8")).toBe(
      "Root MIT License v2\n"
    );
    await expect(
      importSkill(
        root,
        {
          id: "root-omitted-notice",
          repo: repository,
          path: rootSkillPath,
          mode: "customized",
          license: "MIT",
          notices: ["NOTICE"],
          rootNotices: ["LICENSE"],
          commit: second,
        },
        local
      )
    ).rejects.toThrow("every rootNotices entry must appear in notices");
    await expect(
      importSkill(
        root,
        {
          id: "root-skill-md",
          repo: repository,
          path: rootSkillPath,
          mode: "tracked",
          license: "MIT",
          notices: ["SKILL.md"],
          rootNotices: ["SKILL.md"],
          commit: second,
        },
        local
      )
    ).rejects.toThrow();
    await mkdir(path.join(checkout, "plugin", "skills", "mapped"), { recursive: true });
    await writeFile(path.join(checkout, "plugin", "LICENSE"), "Plugin MIT License\n");
    await writeFile(
      path.join(checkout, "plugin", "skills", "mapped", "SKILL.md"),
      "---\nname: mapped\ndescription: Skill with mapped plugin notice.\n---\nBody.\n"
    );
    const mappedCommit = commit("Add mapped-notice skill");
    await importSkill(
      root,
      {
        id: "mapped",
        repo: repository,
        path: "plugin/skills/mapped",
        mode: "tracked",
        license: "MIT",
        notices: ["LICENSE"],
        rootNotices: [{ from: "plugin/LICENSE", to: "LICENSE" }],
        commit: mappedCommit,
      },
      local
    );
    expect(await readFile(path.join(root, "skills", "mapped", "LICENSE"), "utf8")).toBe(
      "Plugin MIT License\n"
    );
  });
});

describe("catalog updates", () => {
  it("requires an explicit commit SHA when applying an update", async () => {
    await importExample("tracked");
    await writeFile(remoteFile("SKILL.md"), instructions + "Updated.\n");
    commit("Update tracked instructions");
    await expect(updateSkill(root, { id: name }, local)).rejects.toThrow("Explicit --commit SHA");
  });

  it("dry-runs a tracked update and then replaces both trees and provenance", async () => {
    await importExample("tracked");
    await writeFile(remoteFile("SKILL.md"), instructions + "Updated.\n");
    await rm(remoteFile("notes.md"));
    const next = commit("Update tracked instructions");
    const before = await sources();
    expect(await updateSkill(root, { id: name, "dry-run": true }, local)).toMatchObject({
      range: `${base}..${next}`,
      commits: [`${next} Update tracked instructions`],
      diff: expect.stringContaining("+Updated."),
      approvedDiff: expect.stringContaining("+Updated."),
      applied: false,
    });
    expect(await sources()).toBe(before);
    expect(await readFile(own("SKILL.md"), "utf8")).toBe(instructions);
    expect(await updateSkill(root, { id: name, commit: next }, local)).toMatchObject({
      applied: true,
    });
    for (const file of [own("SKILL.md"), baseline("SKILL.md")]) {
      expect(await readFile(file, "utf8")).toBe(instructions + "Updated.\n");
    }
    await expect(readFile(own("notes.md"))).rejects.toMatchObject({ code: "ENOENT" });
    expect((await readSkillSources(root)).get(name)).toMatchObject({ commit: next });
  });

  it("three-way merges non-overlapping edits in dry-run and apply and advances the baseline", async () => {
    await importExample("customized");
    await writeFile(own("notes.md"), notes.replace("Local footer", "Customized footer"));
    const upstream = notes.replace("Upstream heading", "Updated heading");
    await writeFile(remoteFile("notes.md"), upstream);
    const next = commit("Update heading");
    const dryRunResult = await updateSkill(
      root,
      { id: name, "dry-run": true, previewMaxBytes: 32 },
      local
    );
    expect(dryRunResult).toMatchObject({
      applied: false,
      conflicts: [],
      diffTruncated: true,
      approvedDiffTruncated: true,
    });
    expect(dryRunResult.diff.length).toBeLessThanOrEqual(32);
    expect(dryRunResult.approvedDiff.length).toBeLessThanOrEqual(32);
    expect(await readFile(own("notes.md"), "utf8")).toBe(
      notes.replace("Local footer", "Customized footer")
    );
    expect(await updateSkill(root, { id: name, commit: next }, local)).toMatchObject({
      applied: true,
      diffTruncated: false,
      approvedDiff: "",
      approvedDiffTruncated: false,
      conflicts: [],
    });
    expect(await readFile(own("notes.md"), "utf8")).toBe(
      upstream.replace("Local footer", "Customized footer")
    );
    expect(await readFile(baseline("notes.md"), "utf8")).toBe(upstream);
    expect((await readSkillSources(root)).get(name)).toMatchObject({ commit: next });
  });

  it("reports conflicting edits and deletes in both dry-run and apply without mutating catalog", async () => {
    await importExample("customized");
    const edited = notes.replace("Upstream heading", "Customized heading");
    await writeFile(own("notes.md"), edited);
    await writeFile(own("extra.md"), "Locally edited extra\n");
    await writeFile(
      remoteFile("notes.md"),
      notes.replace("Upstream heading", "Different upstream heading")
    );
    await rm(remoteFile("extra.md"));
    const next = commit("Edit notes and remove extra");
    const before = await sources();
    for (const input of [
      { id: name, "dry-run": true },
      { id: name, commit: next },
    ]) {
      expect(await updateSkill(root, input, local)).toMatchObject({
        applied: false,
        conflicts: ["extra.md", "notes.md"],
      });
    }
    expect(await sources()).toBe(before);
    expect(await readFile(own("notes.md"), "utf8")).toBe(edited);
    expect(await readFile(baseline("notes.md"), "utf8")).toBe(notes);
  });

  it("recovers an interrupted publish before the next write and preserves backups on rollback error", async () => {
    await importExample("tracked");
    const lockDir = path.join(root, ".ega-skills.lock");
    const backupDir = path.join(lockDir, "backup");
    const stageDir = path.join(lockDir, "stage");
    await mkdir(backupDir, { recursive: true });
    await mkdir(stageDir, { recursive: true });
    const skillDest = path.join(root, "skills", name);
    const skillBackup = path.join(backupDir, "0");
    await rename(skillDest, skillBackup);
    await mkdir(skillDest, { recursive: true });
    await writeFile(own("SKILL.md"), "interrupted partial write\n");
    await writeFile(
      path.join(lockDir, "journal.json"),
      JSON.stringify({
        pid: 999999999,
        state: "committing",
        upstreamCreated: false,
        moves: [
          {
            staged: path.join(stageDir, "skills", name),
            destination: skillDest,
            backup: skillBackup,
            hadExisting: true,
          },
        ],
      })
    );

    const skillsDir = path.join(root, "skills");
    await chmod(skillsDir, 0o500);
    try {
      await expect(recoverCatalog(root)).rejects.toThrow();
      expect(await readFile(path.join(skillBackup, "SKILL.md"), "utf8")).toBe(instructions);
    } finally {
      await chmod(skillsDir, 0o700);
    }

    await writeFile(remoteFile("SKILL.md"), instructions + "Recovered update.\n");
    const next = commit("Update after crash");
    expect(await updateSkill(root, { id: name, commit: next }, local)).toMatchObject({
      applied: true,
    });
    expect(await readFile(own("SKILL.md"), "utf8")).toBe(instructions + "Recovered update.\n");
  });

  it("recovers an abandoned empty lock directory and serializes concurrent recovery", async () => {
    await importExample("tracked");
    const lockDir = path.join(root, ".ega-skills.lock");
    await mkdir(lockDir);
    const results = await Promise.allSettled([recoverCatalog(root), recoverCatalog(root)]);
    const recoveredCount = results.filter(
      (result) => result.status === "fulfilled" && result.value === true
    ).length;
    expect(recoveredCount).toBe(1);
    await expect(readFile(own("SKILL.md"), "utf8")).resolves.toBe(instructions);
  });
});
