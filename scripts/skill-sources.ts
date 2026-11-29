import { lstat, readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";

const skillId = z
  .string()
  .max(64)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/u);
const relativePath = z
  .string()
  .refine((value) =>
    value
      .split("/")
      .every(
        (segment) => segment.length > 0 && !segment.startsWith(".") && !/[\\\p{Cc}]/u.test(segment)
      )
  );
const externalSource = {
  id: skillId,
  repository: z.string().regex(/^https:\/\/[a-z0-9.-]+\/[a-z0-9_.-]+(?:\/[a-z0-9_.-]+)+$/iu),
  path: z.union([z.literal("."), relativePath]),
  commit: z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u),
  license: z.string().trim().min(1).max(256),
  notices: z.array(relativePath).min(1),
  baselineDigest: z.string().regex(/^sha256:[a-f0-9]{64}$/u),
};

const sourcesSchema = z.array(
  z.discriminatedUnion("mode", [
    z.strictObject({ id: skillId, mode: z.literal("owned") }),
    z.strictObject({ ...externalSource, mode: z.literal("tracked") }),
    z.strictObject({ ...externalSource, mode: z.literal("customized") }),
  ])
);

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
