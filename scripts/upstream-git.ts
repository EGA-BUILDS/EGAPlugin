import { Buffer } from "node:buffer";
import { execFile, spawn } from "node:child_process";
import { lstat, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { DEFAULT_LIMITS } from "./build-skills.ts";
import {
  commitId,
  normalizeRootNotice,
  relativePath,
  type RootNoticeEntry,
} from "./skill-sources.ts";

const exec = promisify(execFile);
const gitEnv = {
  PATH: process.env.PATH,
  LANG: "C",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_TERMINAL_PROMPT: "0",
  GIT_NO_REPLACE_OBJECTS: "1",
};
export type Snapshot = Map<string, Buffer>;
export type ResolveRepository = (repository: string) => string;
const remote: ResolveRepository = (repository) => repository;

export class UnsupportedSnapshotError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UnsupportedSnapshotError";
  }
}

async function git(cwd: string, args: string[], allowFile = false): Promise<Buffer> {
  const { stdout } = await exec(
    "git",
    [
      "-c",
      "core.hooksPath=/dev/null",
      "-c",
      "http.followRedirects=false",
      "-c",
      "protocol.allow=never",
      "-c",
      "protocol.https.allow=always",
      "-c",
      `protocol.file.allow=${allowFile ? "always" : "never"}`,
      ...args,
    ],
    { cwd, env: gitEnv, encoding: "buffer", maxBuffer: 8 * 1024 * 1024, timeout: 120_000 }
  );
  return stdout;
}

export async function withTemp<T>(
  use: (directory: string) => Promise<T>,
  root = tmpdir()
): Promise<T> {
  const directory = await mkdtemp(path.join(root, ".ega-skills-"));
  try {
    return await use(directory);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

export async function withUpstream<T>(
  repository: string,
  branch: string | undefined,
  use: (upstream: Awaited<ReturnType<typeof openUpstream>>) => Promise<T>,
  resolve: ResolveRepository = remote
): Promise<T> {
  return withTemp(async (directory) => {
    if (branch !== undefined) await git(directory, ["check-ref-format", `refs/heads/${branch}`]);
    const location = resolve(repository);
    const allowFile = location !== repository;
    await git(
      directory,
      [
        "clone",
        "--bare",
        "--quiet",
        "--template=",
        ...(branch ? ["--branch", branch] : []),
        "--",
        location,
        "repository",
      ],
      allowFile
    );
    return use(await openUpstream(path.join(directory, "repository"), branch, allowFile));
  });
}

async function openUpstream(directory: string, branch: string | undefined, allowFile: boolean) {
  const output = async (...args: string[]) =>
    (await git(directory, args, allowFile)).toString("utf8").trimEnd();
  const head = await output("rev-parse", "--verify", branch ? `refs/heads/${branch}` : "HEAD");
  const tree = (commit: string, folder: string) =>
    folder === "." ? commit : `${commit}:${folder}`;

  return {
    head,
    async verifyCommit(commit: string) {
      commitId.parse(commit);
      const localType = await output("cat-file", "-t", commit).catch(() => undefined);
      if (localType === undefined) {
        await output("fetch", "--no-tags", "origin", commit);
      }
      if ((localType ?? (await output("cat-file", "-t", commit))) !== "commit") {
        throw new Error(`Not a commit: ${commit}`);
      }
      return commit;
    },
    async skillEntryState(
      commit: string,
      folder: string
    ): Promise<"blob" | "absent" | "unsupported"> {
      const files = await output(
        "ls-tree",
        commit,
        "--",
        folder === "." ? "SKILL.md" : `:(literal)${folder}/SKILL.md`
      );
      if (!files) return "absent";
      return /^100(?:644|755) blob /u.test(files) ? "blob" : "unsupported";
    },
    async matches(commit: string, folder: string) {
      return (await this.skillEntryState(commit, folder)) === "blob";
    },
    async discover(folder: string) {
      const prefix = folder === "." ? "" : `${folder}/`;
      const listing = await git(directory, [
        "ls-tree",
        "-r",
        "-z",
        head,
        "--",
        ...(prefix ? [`:(literal)${prefix}`] : []),
      ]);
      return listing
        .toString("utf8")
        .split("\0")
        .flatMap((entry) => {
          const [, name] = entry.split("\t", 2);
          if (!name || !/^100(?:644|755) blob /u.test(entry) || !name.startsWith(prefix)) return [];
          const relative = name.slice(prefix.length);
          return /^[^/]+\/SKILL\.md$/u.test(relative) ? [name.slice(0, -"/SKILL.md".length)] : [];
        });
    },
    async commits(folder: string) {
      const history = await output(
        "log",
        "--format=%H",
        head,
        "--",
        ...(folder === "." ? [] : [`:(literal)${folder}`])
      );
      return history ? history.split("\n") : [];
    },
    async tags(commit: string) {
      const tags = await output("tag", "--points-at", commit);
      return tags ? tags.split("\n") : [];
    },
    async compare(
      old: string,
      next: string,
      folder: string,
      patch = false,
      maxPatchBytes = 256 * 1024,
      rootNotices?: readonly RootNoticeEntry[]
    ) {
      const range = `${old}..${next}`;
      const spec =
        folder === "."
          ? []
          : [
              `:(literal)${folder}`,
              ...(rootNotices ?? []).map((entry) => `:(literal)${normalizeRootNotice(entry).from}`),
            ];
      const subjects = await output("log", "--format=%H %s", range, "--", ...spec);
      const diffArgs = [
        "diff",
        "--no-ext-diff",
        "--no-textconv",
        ...(patch ? ["--binary", "--no-color"] : ["--stat"]),
        old,
        next,
        "--",
        ...spec,
      ];
      const { diff, truncated } = patch
        ? await streamGitDiff(directory, diffArgs, allowFile, maxPatchBytes)
        : { diff: await output(...diffArgs), truncated: false };
      return {
        range,
        commits: subjects ? subjects.split("\n") : [],
        diff,
        diffTruncated: truncated,
      };
    },
    async snapshot(
      commit: string,
      folder: string,
      rootNotices?: readonly RootNoticeEntry[]
    ): Promise<Snapshot> {
      const files: Snapshot = new Map();
      const listing = await git(directory, ["ls-tree", "-r", "-l", "-z", tree(commit, folder)]);
      let bytes = 0;
      const addRecord = async (record: string, expectedSource?: string, targetPath?: string) => {
        const match = /^100(?:644|755) blob ([a-f0-9]+) +([0-9]+)\t([^\n]+)$/u.exec(record);
        const dest = targetPath ?? match?.[3];
        if (
          !match?.[1] ||
          !match[2] ||
          !match[3] ||
          !dest ||
          !relativePath.safeParse(dest).success ||
          match[3].includes("\uFFFD") ||
          (expectedSource !== undefined && match[3] !== expectedSource)
        )
          throw new UnsupportedSnapshotError(
            `Unsupported upstream tree entry: ${JSON.stringify(record)}`
          );
        const size = Number(match[2]);
        bytes += size;
        if (
          size > DEFAULT_LIMITS.fileBytes ||
          bytes > DEFAULT_LIMITS.skillBytes ||
          files.size >= DEFAULT_LIMITS.skillFiles
        )
          throw new UnsupportedSnapshotError("Upstream snapshot exceeds catalog limits");
        files.set(dest, await git(directory, ["cat-file", "blob", match[1]]));
      };
      for (const record of listing.toString("utf8").split("\0")) {
        if (!record) continue;
        await addRecord(record);
      }
      if (!files.has("SKILL.md"))
        throw new UnsupportedSnapshotError(`No SKILL.md at ${folder} in ${commit}`);
      for (const entry of rootNotices ?? []) {
        const { from, to } = normalizeRootNotice(entry);
        if (to === "SKILL.md") {
          throw new UnsupportedSnapshotError("SKILL.md cannot be a root notice");
        }
        if (files.has(to)) {
          throw new UnsupportedSnapshotError(
            `Root notice conflicts with existing skill file: ${to}`
          );
        }
        const rootListing = await git(directory, [
          "ls-tree",
          "-l",
          "-z",
          commit,
          "--",
          `:(literal)${from}`,
        ]);
        const records = rootListing.toString("utf8").split("\0").filter(Boolean);
        if (records.length !== 1 || !records[0]) {
          throw new UnsupportedSnapshotError(`Missing root notice ${from} in ${commit}`);
        }
        await addRecord(records[0], from, to);
      }
      return files;
    },
  };
}

export async function readSnapshot(directory: string): Promise<Snapshot> {
  const files: Snapshot = new Map();
  if (!(await lstat(directory)).isDirectory()) throw new Error(`Expected directory: ${directory}`);
  async function walk(prefix = "") {
    for (const entry of await readdir(path.join(directory, prefix), { withFileTypes: true })) {
      const name = relativePath.parse(prefix + entry.name);
      if (entry.isDirectory()) await walk(name + "/");
      else if (entry.isFile()) files.set(name, await readFile(path.join(directory, name)));
      else throw new Error(`Unsupported local entry: ${name}`);
    }
  }
  await walk();
  if (!files.has("SKILL.md")) throw new Error("Local snapshot is missing SKILL.md");
  return files;
}

export async function writeSnapshot(directory: string, snapshot: Snapshot) {
  await mkdir(directory, { recursive: true });
  for (const [name, contents] of snapshot) {
    const target = path.join(directory, name);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, contents, { flag: "wx" });
  }
}

export async function gitDiff(cwd: string, left: string, right: string): Promise<string> {
  try {
    return (
      await git(cwd, [
        "diff",
        "--no-index",
        "--no-ext-diff",
        "--no-textconv",
        "--numstat",
        "--",
        left,
        right,
      ])
    ).toString("utf8");
  } catch (error) {
    if (
      error &&
      typeof error === "object" &&
      "code" in error &&
      error.code === 1 &&
      "stdout" in error
    ) {
      const stdout = error.stdout;
      if (Buffer.isBuffer(stdout)) return String(stdout);
    }
    throw error;
  }
}

async function streamGitDiff(
  cwd: string,
  args: string[],
  allowFile: boolean,
  maxBytes: number
): Promise<{ diff: string; truncated: boolean }> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      "git",
      [
        "-c",
        "core.hooksPath=/dev/null",
        "-c",
        "http.followRedirects=false",
        "-c",
        "protocol.allow=never",
        "-c",
        "protocol.https.allow=always",
        "-c",
        `protocol.file.allow=${allowFile ? "always" : "never"}`,
        ...args,
      ],
      { cwd, env: gitEnv, stdio: ["ignore", "pipe", "pipe"] }
    );
    const chunks: Buffer[] = [];
    let collected = 0;
    let truncated = false;
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error("git diff preview timed out"));
    }, 120_000);
    child.stdout.on("data", (chunk: Buffer) => {
      if (truncated) return;
      if (collected + chunk.byteLength > maxBytes) {
        const remaining = maxBytes - collected;
        if (remaining > 0) chunks.push(chunk.subarray(0, remaining));
        collected = maxBytes;
        truncated = true;
        child.kill("SIGTERM");
        return;
      }
      chunks.push(chunk);
      collected += chunk.byteLength;
    });
    child.stderr.on("data", (chunk: Buffer) => {
      if (stderr.length < 4096) stderr += chunk.toString("utf8");
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      if (truncated || code === 0 || code === 1) {
        resolve({ diff: Buffer.concat(chunks).toString("utf8"), truncated });
        return;
      }
      reject(new Error(`git diff failed (${code ?? signal}): ${stderr.trim()}`));
    });
  });
}

export async function gitDiffPreview(
  cwd: string,
  left: string,
  right: string,
  maxBytes = 256 * 1024
): Promise<{ diff: string; truncated: boolean }> {
  return streamGitDiff(
    cwd,
    [
      "diff",
      "--no-index",
      "--no-ext-diff",
      "--no-textconv",
      "--binary",
      "--no-color",
      "--",
      left,
      right,
    ],
    false,
    maxBytes
  );
}

export async function mergeText(cwd: string, base: Buffer, ours: Buffer, theirs: Buffer) {
  await Promise.all([
    writeFile(path.join(cwd, "base"), base),
    writeFile(path.join(cwd, "ours"), ours),
    writeFile(path.join(cwd, "theirs"), theirs),
  ]);
  try {
    return await git(cwd, ["merge-file", "--stdout", "--", "ours", "base", "theirs"]);
  } catch (error) {
    if (
      error &&
      typeof error === "object" &&
      "code" in error &&
      typeof error.code === "number" &&
      ((error.code >= 1 && error.code <= 127) || error.code === 255)
    )
      return undefined;
    throw error;
  }
}
