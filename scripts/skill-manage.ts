import { spawn } from "node:child_process";
import {
  cp,
  lstat,
  mkdir,
  mkdtemp,
  open,
  readdir,
  readFile,
  rename,
  rm,
  rmdir,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";
import { z } from "zod";
import { buildCatalog, digestUpstreamSnapshot } from "./build-skills.ts";
import {
  commitId,
  hasAllRootNotices,
  licenseId,
  notices,
  readSkillSources,
  readUpstreamFolders,
  repositoryUrl,
  rootNotices,
  skillId,
  skillPath,
  type ExternalSource,
} from "./skill-sources.ts";
import {
  gitDiff,
  gitDiffPreview,
  mergeText,
  readSnapshot,
  UnsupportedSnapshotError,
  withTemp,
  withUpstream,
  writeSnapshot,
  type ResolveRepository,
  type Snapshot,
} from "./upstream-git.ts";

const importOptions = z
  .strictObject({
    id: skillId,
    repo: repositoryUrl,
    path: skillPath,
    mode: z.enum(["tracked", "customized"]),
    license: licenseId,
    notices,
    rootNotices: rootNotices.optional(),
    commit: commitId,
  })
  .refine(hasAllRootNotices, {
    path: ["rootNotices"],
    message: "every rootNotices entry must appear in notices",
  });

const findOptions = z.strictObject({
  local: z.string().min(1),
  repo: repositoryUrl,
  path: skillPath,
  branch: z.string().min(1).optional(),
});

const updateOptions = z.strictObject({
  id: skillId,
  commit: commitId.optional(),
  "dry-run": z.boolean().optional(),
  previewMaxBytes: z.number().int().positive().optional(),
});

const transactionJournalSchema = z.strictObject({
  pid: z.number().int().positive(),
  state: z.enum(["staging", "committing", "committed"]),
  upstreamCreated: z.boolean(),
  moves: z.array(
    z.strictObject({
      staged: z.string().min(1),
      destination: z.string().min(1),
      backup: z.string().min(1),
      hadExisting: z.boolean(),
    })
  ),
});

export type TransactionJournal = z.infer<typeof transactionJournalSchema>;

function same(left: Buffer | undefined, right: Buffer | undefined) {
  return left === undefined ? right === undefined : right !== undefined && left.equals(right);
}

async function pathExists(target: string): Promise<boolean> {
  return lstat(target).then(
    () => true,
    (error: unknown) => {
      if (error && typeof error === "object" && "code" in error && error.code === "ENOENT")
        return false;
      throw error;
    }
  );
}

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error: unknown) {
    return !(error && typeof error === "object" && "code" in error && error.code === "ESRCH");
  }
}

export async function findBase(input: unknown, resolve?: ResolveRepository) {
  const options = findOptions.parse(input);
  const local = await readSnapshot(options.local);
  return withUpstream(
    options.repo,
    options.branch,
    (upstream) =>
      withTemp(async (directory) => {
        await writeSnapshot(path.join(directory, "local"), local);
        let best: { commit: string; score: number; match: string } | undefined;
        const skipped: { commit: string; reason: string }[] = [];
        for (const commit of await upstream.commits(options.path)) {
          const entryState = await upstream.skillEntryState(commit, options.path);
          if (entryState === "absent") continue;
          if (entryState === "unsupported") {
            skipped.push({ commit, reason: "Unsupported SKILL.md tree entry" });
            continue;
          }
          let tree: Snapshot;
          try {
            tree = await upstream.snapshot(commit, options.path);
          } catch (error: unknown) {
            if (error instanceof UnsupportedSnapshotError) {
              skipped.push({ commit, reason: error.message });
              continue;
            }
            throw error;
          }
          if (
            tree.size === local.size &&
            [...tree].every(([file, bytes]) => same(bytes, local.get(file)))
          ) {
            best = { commit, score: 0, match: "exact-tree" };
            break;
          }
          const sameInstructions = same(tree.get("SKILL.md"), local.get("SKILL.md"));
          if (best?.match === "exact-skill" && !sameInstructions) continue;
          const candidate = path.join(directory, "candidate");
          await writeSnapshot(candidate, tree);
          const changes = await gitDiff(directory, "local", "candidate");
          await rm(candidate, { recursive: true });
          const score = changes
            .trimEnd()
            .split("\n")
            .reduce((total, row) => {
              const [added, deleted] = row.split("\t");
              return total + (Number(added) || 0) + (Number(deleted) || 0) + 1;
            }, 0);
          if (!best || (sameInstructions && best.match !== "exact-skill") || score < best.score) {
            best = { commit, score, match: sameInstructions ? "exact-skill" : "closest" };
          }
        }
        if (!best) {
          const detail = skipped.length
            ? `\nSkipped unsupported revisions:\n${skipped.map(({ commit, reason }) => `- ${commit}: ${reason}`).join("\n")}`
            : "";
          throw new Error(`No matching skill history at ${options.path}${detail}`);
        }
        return {
          ...best,
          skipped,
          tags: await upstream.tags(best.commit),
          ...(await upstream.compare(best.commit, upstream.head, options.path)),
        };
      }),
    resolve
  );
}

async function mergeSnapshots(base: Snapshot, ours: Snapshot, theirs: Snapshot) {
  return withTemp(async (directory) => {
    const merged: Snapshot = new Map();
    const conflicts = new Set<string>();
    const files = new Set([...base.keys(), ...ours.keys(), ...theirs.keys()]);
    for (const file of [...files].sort()) {
      const before = base.get(file);
      const local = ours.get(file);
      const next = theirs.get(file);
      let contents: Buffer | undefined;
      if (same(local, next) || same(next, before)) contents = local;
      else if (same(local, before)) contents = next;
      else if (before && local && next) {
        contents = await mergeText(directory, before, local, next);
        if (!contents) conflicts.add(file);
      } else {
        conflicts.add(file);
      }
      if (contents) merged.set(file, contents);
    }
    for (const file of merged.keys()) {
      const segments = file.split("/");
      for (let depth = 1; depth < segments.length; depth++) {
        const prefix = segments.slice(0, depth).join("/");
        if (merged.has(prefix)) {
          conflicts.add(prefix);
          conflicts.add(file);
        }
      }
    }
    return { merged, conflicts: [...conflicts].sort() };
  });
}

async function stageCandidate(
  root: string,
  stage: string,
  source: Omit<ExternalSource, "baselineDigest">,
  approved: Snapshot,
  baseline: Snapshot,
  exists: boolean
) {
  const entries = await readSkillSources(root);
  const skills = path.join(root, "skills");
  const upstream = path.join(root, "upstream");
  const stagedSkills = path.join(stage, "skills");
  const stagedUpstream = path.join(stage, "upstream");
  if (!(await lstat(skills)).isDirectory()) throw new Error("Expected skills directory");
  await readUpstreamFolders(root);
  const upstreamExists = await pathExists(upstream);
  await cp(skills, stagedSkills, { recursive: true, verbatimSymlinks: true });
  if (upstreamExists)
    await cp(upstream, stagedUpstream, { recursive: true, verbatimSymlinks: true });
  const approvedPath = path.join("skills", source.id);
  const baselinePath = path.join("upstream", source.id);
  if (exists) {
    await rm(path.join(stage, approvedPath), { recursive: true });
    await rm(path.join(stage, baselinePath), { recursive: true });
  }
  // Claim both directory names before writing, including on the first import.
  await mkdir(stagedUpstream, { recursive: true });
  await mkdir(path.join(stage, approvedPath));
  await mkdir(path.join(stage, baselinePath));
  await writeSnapshot(path.join(stage, approvedPath), approved);
  await writeSnapshot(path.join(stage, baselinePath), baseline);
  const baselineDigest = await digestUpstreamSnapshot(path.join(stage, baselinePath));
  entries.set(source.id, { ...source, baselineDigest });
  await writeFile(
    path.join(stage, "sources.json"),
    JSON.stringify([...entries.values()], null, 2) + "\n"
  );
  await buildCatalog({ skillsDir: stagedSkills, provenanceRoot: stage });
  return { upstreamExists, approvedPath, baselinePath };
}

function lockPath(root: string) {
  return path.join(root, ".ega-skills.lock");
}

function mutexPath(root: string) {
  return path.join(root, ".ega-skills.mutex");
}

function journalPath(dir: string) {
  return path.join(dir, "journal.json");
}

let journalSequence = 0;

async function writeJournalAtomic(dir: string, journal: TransactionJournal) {
  const tempFile = path.join(dir, `journal.tmp.${process.pid}.${++journalSequence}`);
  const payload = JSON.stringify(journal, null, 2) + "\n";
  const handle = await open(tempFile, "wx");
  try {
    await handle.writeFile(payload, "utf8");
    await handle.sync();
  } catch (error: unknown) {
    await handle.close().catch(() => undefined);
    await rm(tempFile, { force: true }).catch(() => undefined);
    throw error;
  }
  await handle.close();
  await rename(tempFile, journalPath(dir));
}

async function detachAndRemoveLock(root: string, lock: string) {
  if (!(await pathExists(lock))) return;
  const detached = path.join(root, `.ega-skills-release-${process.pid}-${++journalSequence}`);
  await rename(lock, detached);
  await rm(detached, { recursive: true, force: true });
}

async function rollbackMoves(root: string, journal: TransactionJournal) {
  for (const move of [...journal.moves].reverse()) {
    const hasBackup = await pathExists(move.backup);
    if (hasBackup) {
      if (await pathExists(move.destination)) {
        await rm(move.destination, { recursive: true, force: true });
      }
      await rename(move.backup, move.destination);
    } else if (
      !move.hadExisting &&
      (await pathExists(move.destination)) &&
      !(await pathExists(move.staged))
    ) {
      await rm(move.destination, { recursive: true, force: true });
    }
  }
  if (journal.upstreamCreated) {
    await rmdir(path.join(root, "upstream")).catch((error: unknown) => {
      if (
        error &&
        typeof error === "object" &&
        "code" in error &&
        (error.code === "ENOENT" || error.code === "ENOTEMPTY")
      )
        return;
      throw error;
    });
  }
}

/**
 * Acquires a non-blocking kernel advisory flock on `.ega-skills.mutex` using an
 * open file description owned directly by this process. A short-lived `flock -n 3`
 * locks the inherited descriptor and exits, while this process retains the lock
 * until the handle closes or the process exits/is killed.
 */
async function withCatalogMutex<T>(root: string, operation: () => Promise<T>): Promise<T> {
  const handle = await open(mutexPath(root), "a");
  try {
    await new Promise<void>((resolve, reject) => {
      const child = spawn("flock", ["-n", "3"], {
        cwd: root,
        stdio: ["ignore", "ignore", "pipe", handle.fd],
      });
      let stderr = "";
      child.stderr?.setEncoding("utf8");
      child.stderr?.on("data", (chunk: string) => {
        if (stderr.length < 4096) stderr += chunk;
      });
      child.on("error", reject);
      child.on("close", (code) => {
        if (code === 0) {
          resolve();
          return;
        }
        reject(
          new Error(
            code === 1
              ? "Catalog lock is busy"
              : `Failed to acquire catalog mutex (${code ?? "signal"}): ${stderr.trim()}`
          )
        );
      });
    });
    return await operation();
  } finally {
    await handle.close();
  }
}

async function recoverOrTakeoverUnlocked(root: string, takeover: boolean): Promise<boolean> {
  const lock = lockPath(root);
  if (!(await pathExists(lock))) return false;
  const journalFile = journalPath(lock);
  if (!(await pathExists(journalFile))) {
    const entries = await readdir(lock);
    if (entries.length > 0) {
      throw new Error(`Catalog lock exists without journal: ${lock}`);
    }
    await rmdir(lock);
    return !takeover;
  }
  const journal = transactionJournalSchema.parse(JSON.parse(await readFile(journalFile, "utf8")));
  if (isProcessAlive(journal.pid)) {
    throw new Error(`Catalog lock is held by running process ${journal.pid}`);
  }
  if (journal.state === "committing") {
    await rollbackMoves(root, journal);
  }
  if (takeover) {
    await rm(path.join(lock, "stage"), { recursive: true, force: true });
    await rm(path.join(lock, "backup"), { recursive: true, force: true });
    await writeJournalAtomic(lock, {
      pid: process.pid,
      state: "staging",
      upstreamCreated: false,
      moves: [],
    });
    return true;
  }
  await detachAndRemoveLock(root, lock);
  return true;
}

export async function recoverCatalog(root: string): Promise<boolean> {
  return withCatalogMutex(root, () => recoverOrTakeoverUnlocked(root, false));
}

async function initializeFreshLockUnlocked(root: string): Promise<void> {
  const lock = lockPath(root);
  const initDir = await mkdtemp(path.join(root, ".ega-skills-init-"));
  try {
    await writeJournalAtomic(initDir, {
      pid: process.pid,
      state: "staging",
      upstreamCreated: false,
      moves: [],
    });
    await rename(initDir, lock);
  } catch (error: unknown) {
    await rm(initDir, { recursive: true, force: true }).catch(() => undefined);
    throw error;
  }
}

async function withCatalogLock<T>(root: string, operation: (lockDir: string) => Promise<T>) {
  return withCatalogMutex(root, async () => {
    const lock = lockPath(root);
    const tookOver = await recoverOrTakeoverUnlocked(root, true);
    if (!tookOver) {
      await initializeFreshLockUnlocked(root);
    }
    let preserveOnError = false;
    try {
      return await operation(lock);
    } catch (error: unknown) {
      if (
        error &&
        typeof error === "object" &&
        "preserveLock" in error &&
        error.preserveLock === true
      ) {
        preserveOnError = true;
      }
      throw error;
    } finally {
      if (!preserveOnError) {
        await detachAndRemoveLock(root, lock);
      }
    }
  });
}

async function publish(
  root: string,
  lockDir: string,
  source: Omit<ExternalSource, "baselineDigest">,
  approved: Snapshot,
  baseline: Snapshot,
  exists: boolean
) {
  const stage = path.join(lockDir, "stage");
  const backup = path.join(lockDir, "backup");
  await mkdir(stage);
  await mkdir(backup);
  const { upstreamExists, approvedPath, baselinePath } = await stageCandidate(
    root,
    stage,
    source,
    approved,
    baseline,
    exists
  );
  const moves = [approvedPath, baselinePath, "sources.json"].map((relative, index) => ({
    staged: path.join(stage, relative),
    destination: path.join(root, relative),
    backup: path.join(backup, String(index)),
    hadExisting: exists || relative === "sources.json",
  }));
  const journal: TransactionJournal = {
    pid: process.pid,
    state: "committing",
    upstreamCreated: !upstreamExists,
    moves,
  };
  await writeJournalAtomic(lockDir, journal);
  if (!upstreamExists) await mkdir(path.join(root, "upstream"));
  try {
    for (const move of moves) {
      if (move.hadExisting) {
        await rename(move.destination, move.backup);
      }
      await rename(move.staged, move.destination);
    }
    await writeJournalAtomic(lockDir, { ...journal, state: "committed" });
  } catch (publishError: unknown) {
    try {
      await rollbackMoves(root, journal);
    } catch (rollbackError: unknown) {
      const combined = new Error(
        `Publish failed and rollback did not complete; backups preserved in ${lockDir}: ${
          rollbackError instanceof Error ? rollbackError.message : String(rollbackError)
        }`,
        { cause: publishError }
      ) as Error & { preserveLock?: boolean };
      combined.preserveLock = true;
      throw combined;
    }
    throw publishError;
  }
}

export async function importSkill(root: string, input: unknown, resolve?: ResolveRepository) {
  const { repo, commit: requested, ...options } = importOptions.parse(input);
  return withCatalogLock(root, async (lockDir) => {
    if ((await readSkillSources(root)).has(options.id))
      throw new Error(`Skill already exists: ${options.id}`);
    return withUpstream(
      repo,
      undefined,
      async (upstream) => {
        const commit = await upstream.verifyCommit(requested);
        const baseline = await upstream.snapshot(commit, options.path, options.rootNotices);
        await publish(
          root,
          lockDir,
          { ...options, repository: repo, commit },
          baseline,
          baseline,
          false
        );
        return { id: options.id, mode: options.mode, commit };
      },
      resolve
    );
  });
}

export async function updateSkill(root: string, input: unknown, resolve?: ResolveRepository) {
  const options = updateOptions.parse(input);
  const dryRun = options["dry-run"] ?? false;
  if (!dryRun && options.commit === undefined) {
    throw new Error(
      "Explicit --commit SHA is required when applying an update; run with --dry-run first to inspect HEAD"
    );
  }
  const update = async (lockDir?: string) => {
    await buildCatalog({ skillsDir: path.join(root, "skills"), provenanceRoot: root });
    const source = (await readSkillSources(root)).get(options.id);
    if (!source || source.mode === "owned")
      throw new Error(`No external skill named ${options.id}`);
    return withUpstream(
      source.repository,
      undefined,
      async (upstream) => {
        const commit = await upstream.verifyCommit(options.commit ?? upstream.head);
        await upstream.verifyCommit(source.commit);
        const comparison = await upstream.compare(
          source.commit,
          commit,
          source.path,
          dryRun,
          options.previewMaxBytes,
          source.rootNotices
        );
        if (commit === source.commit) {
          return {
            ...comparison,
            approvedDiff: "",
            approvedDiffTruncated: false,
            conflicts: [],
            applied: false,
          };
        }
        const baseline = await upstream.snapshot(commit, source.path, source.rootNotices);
        let approved = baseline;
        if (source.mode === "customized") {
          const upstreamDir = path.join(root, "upstream");
          if (!(await lstat(upstreamDir)).isDirectory())
            throw new Error("Expected upstream directory");
          const { merged, conflicts } = await mergeSnapshots(
            await readSnapshot(path.join(upstreamDir, source.id)),
            await readSnapshot(path.join(root, "skills", source.id)),
            baseline
          );
          if (conflicts.length) {
            return {
              ...comparison,
              approvedDiff: "",
              approvedDiffTruncated: false,
              conflicts,
              applied: false,
            };
          }
          approved = merged;
        }
        if (dryRun) {
          const preview = await withTemp(async (stage) => {
            const { approvedPath } = await stageCandidate(
              root,
              stage,
              { ...source, commit },
              approved,
              baseline,
              true
            );
            return gitDiffPreview(
              root,
              path.join(root, approvedPath),
              path.join(stage, approvedPath),
              options.previewMaxBytes
            );
          });
          return {
            ...comparison,
            approvedDiff: preview.diff,
            approvedDiffTruncated: preview.truncated,
            conflicts: [],
            applied: false,
          };
        }
        await publish(root, lockDir!, { ...source, commit }, approved, baseline, true);
        return {
          ...comparison,
          approvedDiff: "",
          approvedDiffTruncated: false,
          conflicts: [],
          applied: true,
        };
      },
      resolve
    );
  };
  return dryRun ? update() : withCatalogLock(root, (lockDir) => update(lockDir));
}

async function main() {
  const [command, ...args] = process.argv.slice(2);
  const root = process.cwd();
  if (command === "find-base") {
    const { values } = parseArgs({
      args,
      options: {
        local: { type: "string" },
        repo: { type: "string" },
        path: { type: "string" },
        branch: { type: "string" },
      },
    });
    const result = await findBase(values);
    const skipped = result.skipped.length
      ? `\nSkipped unsupported revisions:\n${result.skipped.map(({ commit, reason }) => `- ${commit}: ${reason}`).join("\n")}`
      : "";
    console.log(
      `${result.commit} (${result.match}; tags: ${result.tags.join(", ") || "none"})\n${result.range}\n${result.diff}${skipped}`
    );
  } else if (command === "import") {
    const { values } = parseArgs({
      args,
      options: {
        id: { type: "string" },
        repo: { type: "string" },
        path: { type: "string" },
        mode: { type: "string" },
        license: { type: "string" },
        notices: { type: "string" },
        "root-notices": { type: "string" },
        commit: { type: "string" },
      },
    });
    const result = await importSkill(root, {
      id: values.id,
      repo: values.repo,
      path: values.path,
      mode: values.mode,
      license: values.license,
      notices: values.notices?.split(","),
      ...(values["root-notices"]
        ? {
            rootNotices: values["root-notices"].split(",").map((entry) => {
              const split = entry.indexOf(":");
              return split === -1
                ? entry
                : { from: entry.slice(0, split), to: entry.slice(split + 1) };
            }),
          }
        : {}),
      commit: values.commit,
    });
    console.log(`Imported ${result.id} (${result.mode}) at ${result.commit}`);
  } else if (command === "update") {
    const { values } = parseArgs({
      args,
      options: {
        id: { type: "string" },
        commit: { type: "string" },
        "dry-run": { type: "boolean" },
      },
    });
    const result = await updateSkill(root, values);
    console.log(
      [
        result.range,
        ...result.commits,
        ...(result.diffTruncated ? ["Upstream diff (truncated):", result.diff] : [result.diff]),
        ...(result.approvedDiff
          ? [
              result.approvedDiffTruncated
                ? "Proposed approved diff (truncated):"
                : "Proposed approved diff:",
              result.approvedDiff,
            ]
          : []),
        result.applied ? "Applied" : "No changes written",
      ].join("\n")
    );
    if (result.conflicts.length) {
      console.error(`Merge conflicts:\n${result.conflicts.map((file) => `- ${file}`).join("\n")}`);
      process.exitCode = 1;
    }
  } else {
    throw new Error("Usage: pnpm skills:manage <find-base|import|update> [options]");
  }
}

if (import.meta.main) {
  await main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
