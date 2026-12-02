import { lstat, readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";

export const skillId = z
  .string()
  .max(64)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/u);
export const relativePath = z
  .string()
  .refine((value) =>
    value
      .split("/")
      .every(
        (segment) => segment.length > 0 && !segment.startsWith(".") && !/[\\\p{Cc}]/u.test(segment)
      )
  );
export const APPROVED_PUBLIC_GIT_HOSTS = new Set([
  "github.com",
  "gitlab.com",
  "codeberg.org",
  "bitbucket.org",
  "git.sr.ht",
]);

export const repositoryUrl = z
  .string()
  .regex(/^https:\/\/[a-z0-9.-]+\/[a-z0-9_.-]+(?:\/[a-z0-9_.-]+)+$/iu)
  .refine((value) => {
    if (!URL.canParse(value)) return false;
    const url = new URL(value);
    if (url.port !== "" || !APPROVED_PUBLIC_GIT_HOSTS.has(url.hostname.toLowerCase())) return false;
    return value
      .split("/")
      .slice(3)
      .every((segment) => segment !== "." && segment !== "..");
  });
export const skillPath = z.union([z.literal("."), relativePath]);
export const commitId = z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u);
export const licenseId = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9][A-Za-z0-9.+-]*$/u)
  .max(256);
export const notices = z.array(relativePath).min(1);
export const rootNoticeTarget = relativePath.refine((value) => value !== "SKILL.md");
export const rootNoticeEntry = z.union([
  rootNoticeTarget,
  z.strictObject({ from: relativePath, to: rootNoticeTarget }),
]);
export type RootNoticeEntry = z.infer<typeof rootNoticeEntry>;

export function normalizeRootNotice(entry: RootNoticeEntry): { from: string; to: string } {
  return typeof entry === "string" ? { from: entry, to: entry } : entry;
}

export const rootNotices = z
  .array(rootNoticeEntry)
  .min(1)
  .refine(
    (entries) =>
      new Set(entries.map((entry) => normalizeRootNotice(entry).to)).size === entries.length,
    "duplicate rootNotices target"
  );

export function hasAllRootNotices(source: {
  notices: readonly string[];
  rootNotices?: readonly RootNoticeEntry[];
}): boolean {
  return (source.rootNotices ?? []).every((entry) =>
    source.notices.includes(normalizeRootNotice(entry).to)
  );
}

const externalSource = {
  id: skillId,
  repository: repositoryUrl,
  path: skillPath,
  commit: commitId,
  license: z.string().trim().min(1).max(256),
  notices,
  rootNotices: rootNotices.optional(),
  baselineDigest: z.string().regex(/^sha256:[a-f0-9]{64}$/u),
};

const sourcesSchema = z.array(
  z
    .discriminatedUnion("mode", [
      z.strictObject({ id: skillId, mode: z.literal("owned") }),
      z.strictObject({ ...externalSource, mode: z.literal("tracked") }),
      z.strictObject({ ...externalSource, mode: z.literal("customized") }),
    ])
    .refine((source) => source.mode === "owned" || hasAllRootNotices(source), {
      path: ["rootNotices"],
      message: "every rootNotices entry must appear in notices",
    })
);

export type SkillSource = z.infer<typeof sourcesSchema>[number];
export type ExternalSource = Exclude<SkillSource, { mode: "owned" }>;

export async function readSkillSources(root: string) {
  const file = path.join(root, "sources.json");
  if (!(await lstat(file)).isFile()) throw new Error("sources.json must be a regular file");
  const input: unknown = JSON.parse(await readFile(file, "utf8"));
  const result = sourcesSchema.safeParse(input);
  if (!result.success) {
    const fields = result.error.issues.map((issue) => issue.path.join(".") || "(root)");
    throw new Error(`sources.json has invalid fields: ${fields.join(", ")}`);
  }

  const sources = new Map<string, z.infer<typeof sourcesSchema>[number]>();
  for (const source of result.data) {
    if (sources.has(source.id)) throw new Error(`duplicate source for ${source.id}`);
    sources.set(source.id, source);
  }
  return sources;
}

export async function readUpstreamFolders(root: string): Promise<Set<string>> {
  const upstream = path.join(root, "upstream");
  const info = await lstat(upstream).catch((error: unknown) => {
    if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") {
      return undefined;
    }
    throw error;
  });
  if (!info) return new Set();
  if (!info.isDirectory()) throw new Error("upstream must be a directory");

  const folders = new Set<string>();
  for (const entry of await readdir(upstream, { withFileTypes: true })) {
    if (!entry.isDirectory() || !skillId.safeParse(entry.name).success) {
      throw new Error("upstream must contain only skill directories");
    }
    folders.add(entry.name);
  }
  return folders;
}
