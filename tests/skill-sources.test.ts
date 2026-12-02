import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildCatalog, digestUpstreamSnapshot, renderCatalogModule } from "../scripts/build-skills";

const skill = "---\nname: demo\ndescription: Sample skill\n---\nUpstream.\n";
let root: string;
let skillsDir: string;
let upstream: string;

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "ega-provenance-"));
  skillsDir = path.join(root, "skills");
  upstream = path.join(root, "upstream", "demo");
  await mkdir(path.join(skillsDir, "demo"), { recursive: true });
  await writeFile(path.join(skillsDir, "demo", "SKILL.md"), skill);
});

afterEach(async () => rm(root, { recursive: true, force: true }));

async function sources(entries: unknown[]) {
  await writeFile(path.join(root, "sources.json"), JSON.stringify(entries));
}

async function external(mode: "tracked" | "customized") {
  await mkdir(upstream, { recursive: true });
  await writeFile(path.join(upstream, "SKILL.md"), skill);
  await writeFile(path.join(upstream, "NOTICE"), "Public test notice.\n");
  await writeFile(path.join(skillsDir, "demo", "NOTICE"), "Public test notice.\n");
  return {
    id: "demo",
    mode,
    repository: "https://github.com/example/repo",
    path: "skills/demo",
    commit: "a".repeat(40),
    license: "MIT",
    notices: ["NOTICE"],
    baselineDigest: await digestUpstreamSnapshot(upstream),
  };
}

const build = () => buildCatalog({ skillsDir, provenanceRoot: root });

describe("skill provenance", () => {
  it("requires exactly one provenance entry per approved skill", async () => {
    await sources([]);
    await expect(build()).rejects.toThrow("missing sources.json entry");
    const owned = { id: "demo", mode: "owned" };
    await sources([owned, owned]);
    await expect(build()).rejects.toThrow("duplicate source");
    await sources([owned, { ...owned, id: "unapproved" }]);
    await expect(build()).rejects.toThrow("without approved skills");
    await sources([owned]);
    expect((await build()).skills).toHaveLength(1);
    await mkdir(upstream, { recursive: true });
    await expect(build()).rejects.toThrow("without external skills");
  });

  it("requires exact file parity for tracked skills", async () => {
    const source = await external("tracked");
    await sources([source]);
    const rendered = renderCatalogModule(await build());
    expect(rendered).not.toContain(source.repository);
    expect(rendered).not.toContain(source.baselineDigest);
    await writeFile(path.join(skillsDir, "demo", "extra.txt"), "extra");
    await expect(build()).rejects.toThrow("tracked skill differs");
  });

  it("allows customized bytes with an intact baseline and notices", async () => {
    await sources([await external("customized")]);
    await writeFile(path.join(skillsDir, "demo", "SKILL.md"), skill.replace("Upstream.", "Local."));
    const rendered = renderCatalogModule(await build());
    expect(rendered).toContain("Local.");
    expect(rendered).not.toContain("Upstream.");
    await writeFile(path.join(skillsDir, "demo", "NOTICE"), "changed");
    await expect(build()).rejects.toThrow("license or notice");
    await writeFile(path.join(upstream, "SKILL.md"), "changed");
    await expect(build()).rejects.toThrow("baseline digest mismatch");
  });

  it("rejects unsafe provenance values, unapproved hosts, and symlinked snapshots", async () => {
    const source = await external("tracked");
    await sources([{ ...source, path: "../outside", commit: "main" }]);
    await expect(build()).rejects.toThrow("invalid fields");
    for (const badRepo of [
      "https://127.0.0.1/org/repo",
      "https://localhost/org/repo",
      "https://internal.example/org/repo",
    ]) {
      await sources([{ ...source, repository: badRepo }]);
      await expect(build()).rejects.toThrow("invalid fields");
    }
    await sources([{ ...source, mode: "customized", rootNotices: ["LICENSE"] }]);
    await expect(build()).rejects.toThrow("invalid fields");
    await sources([
      { ...source, mode: "customized", notices: ["NOTICE", "SKILL.md"], rootNotices: ["SKILL.md"] },
    ]);
    await expect(build()).rejects.toThrow("invalid fields");
    await sources([source]);
    await rm(upstream, { recursive: true });
    await symlink(path.join(skillsDir, "demo"), upstream);
    await expect(build()).rejects.toThrow("only skill directories");
  });
});
