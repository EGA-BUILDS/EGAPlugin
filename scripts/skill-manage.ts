import { cp, lstat, mkdir, rename, rm, rmdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";
import { z } from "zod";
import { buildCatalog, digestUpstreamSnapshot } from "./build-skills.ts";
import {
  commitId,
  licenseId,
  notices,
  readSkillSources,
  readUpstreamFolders,
  repositoryUrl,
  skillId,
  skillPath,
  type ExternalSource,
} from "./skill-sources.ts";
import {
  gitDiff,
  mergeText,
  readSnapshot,
  withTemp,
  withUpstream,
  writeSnapshot,
  type ResolveRepository,
  type Snapshot,
} from "./upstream-git.ts";

const importOptions = z.strictObject({
  id: skillId,
  repo: repositoryUrl,
  path: skillPath,
  mode: z.enum(["tracked", "customized"]),
  license: licenseId,
  notices,
  commit: commitId.optional(),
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
});

function same(left: Buffer | undefined, right: Buffer | undefined) {
  return left === undefined ? right === undefined : right !== undefined && left.equals(right);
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
        for (const commit of await upstream.commits(options.path)) {
          if (!(await upstream.matches(commit, options.path))) continue;
          const tree = await upstream.snapshot(commit, options.path);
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
        if (!best) throw new Error(`No matching skill history at ${options.path}`);
        return {
          ...best,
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

async function publish(
  root: string,
  source: Omit<ExternalSource, "baselineDigest">,
  approved: Snapshot,
  baseline: Snapshot,
  exists: boolean
) {
  const entries = await readSkillSources(root);
  await withTemp(async (stage) => {
    const skills = path.join(root, "skills");
    const upstream = path.join(root, "upstream");
    const stagedSkills = path.join(stage, "skills");
    const stagedUpstream = path.join(stage, "upstream");
    if (!(await lstat(skills)).isDirectory()) throw new Error("Expected skills directory");
    await readUpstreamFolders(root);
    const upstreamExists = await lstat(upstream).then(
      () => true,
      (error: unknown) => {
        if (error && typeof error === "object" && "code" in error && error.code === "ENOENT")
          return false;
        throw error;
      }
    );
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

    const backup = path.join(stage, "backup");
    await mkdir(backup);
    const installed: string[] = [];
    const backedUp = new Map<string, string>();
    if (!upstreamExists) await mkdir(upstream);
    try {
      for (const [index, relative] of [approvedPath, baselinePath, "sources.json"].entries()) {
        const destination = path.join(root, relative);
        if (exists || relative === "sources.json") {
          const saved = path.join(backup, String(index));
          await rename(destination, saved);
          backedUp.set(destination, saved);
        }
        await rename(path.join(stage, relative), destination);
        installed.push(destination);
      }
    } catch (error) {
      for (const destination of installed.reverse()) await rm(destination, { recursive: true });
      for (const [destination, saved] of backedUp) await rename(saved, destination);
      if (!upstreamExists) await rmdir(upstream);
      throw error;
    }
  }, root);
}

async function withCatalogLock<T>(root: string, operation: () => Promise<T>) {
  const lock = path.join(root, ".ega-skills.lock");
  await mkdir(lock);
  try {
    return await operation();
  } finally {
    await rm(lock, { recursive: true });
  }
}

export async function importSkill(root: string, input: unknown, resolve?: ResolveRepository) {
  const { repo, commit: requested, ...options } = importOptions.parse(input);
  return withCatalogLock(root, async () => {
    if ((await readSkillSources(root)).has(options.id))
      throw new Error(`Skill already exists: ${options.id}`);
    return withUpstream(
      repo,
      undefined,
      async (upstream) => {
        const commit = await upstream.verifyCommit(requested ?? upstream.head);
        const baseline = await upstream.snapshot(commit, options.path);
        await publish(root, { ...options, repository: repo, commit }, baseline, baseline, false);
        return { id: options.id, mode: options.mode, commit };
      },
      resolve
    );
  });
}

export async function updateSkill(root: string, input: unknown, resolve?: ResolveRepository) {
  const options = updateOptions.parse(input);
  const dryRun = options["dry-run"] ?? false;
  const update = async () => {
    if (!dryRun) await buildCatalog({ skillsDir: path.join(root, "skills"), provenanceRoot: root });
    const source = (await readSkillSources(root)).get(options.id);
    if (!source || source.mode === "owned")
      throw new Error(`No external skill named ${options.id}`);
    return withUpstream(
      source.repository,
      undefined,
      async (upstream) => {
        const commit = await upstream.verifyCommit(options.commit ?? upstream.head);
        await upstream.verifyCommit(source.commit);
        const comparison = await upstream.compare(source.commit, commit, source.path, true);
        if (commit === source.commit || dryRun)
          return { ...comparison, conflicts: [], applied: false };
        const baseline = await upstream.snapshot(commit, source.path);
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
          if (conflicts.length) return { ...comparison, conflicts, applied: false };
          approved = merged;
        }
        await publish(root, { ...source, commit }, approved, baseline, true);
        return { ...comparison, conflicts: [], applied: true };
      },
      resolve
    );
  };
  return dryRun ? update() : withCatalogLock(root, update);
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
    console.log(
      `${result.commit} (${result.match}; tags: ${result.tags.join(", ") || "none"})\n${result.range}\n${result.diff}`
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
        commit: { type: "string" },
      },
    });
    const result = await importSkill(root, { ...values, notices: values.notices?.split(",") });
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
        result.diff,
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
