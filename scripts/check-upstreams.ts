import { lstat, readFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { readSkillSources, repositoryUrl, skillPath } from "./skill-sources.ts";
import { withUpstream, type ResolveRepository } from "./upstream-git.ts";

const watchedSchema = z.array(
  z.strictObject({
    name: z.string().trim().min(1).max(128),
    repository: repositoryUrl,
    branch: z.string().min(1).optional(),
    skillsRoot: skillPath.default("."),
  })
);

type Comparison = {
  range: string;
  commits: string[];
  commitCount: number;
  head: string;
  compareUrl?: string;
};
type Finding =
  | ({ status: "up-to-date" | "updated" | "removed"; id: string } & Comparison)
  | { status: "new"; repository: string; path: string; head: string };

function repositoryKey(value: string) {
  const url = new URL(value);
  const key = url.origin + url.pathname;
  return url.hostname === "github.com" ? key.toLowerCase().replace(/\.git$/u, "") : key;
}

export async function checkUpstreams(root: string, resolve?: ResolveRepository) {
  const sources = [...(await readSkillSources(root)).values()].filter(
    (source) => source.mode !== "owned"
  );
  const file = path.join(root, "upstreams.json");
  if (!(await lstat(file)).isFile()) throw new Error("upstreams.json must be a regular file");
  const watched = watchedSchema.parse(JSON.parse(await readFile(file, "utf8")));
  if (new Set(watched.map((entry) => entry.name)).size !== watched.length) {
    throw new Error("Duplicate watch name in upstreams.json");
  }

  const findings: Finding[] = [];
  const repositories = new Set(
    [...sources, ...watched].map((entry) => repositoryKey(entry.repository))
  );
  for (const repository of repositories) {
    const tracked = sources.filter((source) => repositoryKey(source.repository) === repository);
    const watches = watched.filter((watch) => repositoryKey(watch.repository) === repository);
    const refs = new Set([
      ...watches.map((watch) => watch.branch),
      ...(tracked.length ? [undefined] : []),
    ]);
    for (const ref of refs) {
      const location = tracked[0]?.repository ?? watches[0]?.repository ?? repository;
      await withUpstream(
        location,
        ref,
        async (upstream) => {
          if (ref === undefined) {
            for (const source of tracked) {
              await upstream.verifyCommit(source.commit);
              const { range, commits, diff } = await upstream.compare(
                source.commit,
                upstream.head,
                source.path,
                false,
                undefined,
                source.rootNotices
              );
              const exists = await upstream.matches(upstream.head, source.path);
              findings.push({
                status: !exists ? "removed" : commits.length || diff ? "updated" : "up-to-date",
                id: source.id,
                head: upstream.head,
                range,
                commits,
                commitCount: commits.length,
                ...(new URL(repository).hostname === "github.com" && {
                  compareUrl: `${repository}/compare/${source.commit}...${upstream.head}`,
                }),
              });
            }
          }
          const paths = new Set<string>();
          for (const watch of watches.filter((entry) => entry.branch === ref)) {
            for (const folder of await upstream.discover(watch.skillsRoot)) paths.add(folder);
          }
          for (const folder of paths) {
            if (!tracked.some((source) => source.path === folder)) {
              findings.push({ status: "new", repository, path: folder, head: upstream.head });
            }
          }
        },
        resolve
      );
    }
  }

  return findings;
}

export function formatFindings(findings: Finding[]) {
  if (!findings.length) return "No tracked skills or upstream discoveries.";
  return findings
    .map((finding) => {
      if (finding.status === "new") {
        return `- New: ${finding.repository} ${JSON.stringify(finding.path)} at ${finding.head}`;
      }
      const url = finding.compareUrl ? ` (${finding.compareUrl})` : "";
      const commits = finding.commits.map((subject) => `  - ${JSON.stringify(subject)}`);
      return [
        `- ${finding.id}: ${finding.status}, ${finding.range}, ${finding.commitCount} path commits${url}`,
        ...commits,
      ].join("\n");
    })
    .join("\n");
}

if (import.meta.main) {
  try {
    const args = process.argv.slice(2);
    if (args.length && (args.length !== 1 || args[0] !== "--json")) {
      throw new Error("Usage: pnpm skills:check [--json]");
    }
    const findings = await checkUpstreams(process.cwd());
    console.log(args.length ? JSON.stringify(findings, null, 2) : formatFindings(findings));
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
