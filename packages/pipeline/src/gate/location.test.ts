import type { Candidate } from "@bugbunny/shared";
import { afterEach, describe, expect, it } from "vitest";
import { createGitRuntime } from "../runtime/git-runtime.ts";
import type { Runtime } from "../runtime/types.ts";
import {
  createFixtureRepo,
  type FixtureCommit,
  type FixtureRepo,
} from "../testing/fixture-repo.ts";
import { checkLocations } from "./location.ts";

const repos: FixtureRepo[] = [];

async function runtimeFor(commits: FixtureCommit[], maxFileBytes?: number): Promise<Runtime> {
  const repo = await createFixtureRepo(commits);
  repos.push(repo);
  const sha = repo.shas.at(-1) ?? "";
  return createGitRuntime({
    repoPath: repo.path,
    baseSha: sha,
    headSha: sha,
    ...(maxFileBytes === undefined ? {} : { maxFileBytes }),
  });
}

function candidate(id: string, path: string, line: number, endLine?: number): Candidate {
  return {
    id,
    origin: "finder",
    source: "finder:correctness",
    category: "correctness/off-by-one",
    severity: "medium",
    confidence: 0.8,
    title: "Loop reads one element past the end",
    explanation: "The bound should be exclusive.",
    location: { path, line, ...(endLine === undefined ? {} : { endLine }) },
    evidence: [],
  };
}

afterEach(async () => {
  await Promise.all(repos.splice(0).map((repo) => repo.cleanup()));
});

const source = {
  files: { "src/a.ts": "one\ntwo\nthree\nfour\n", "logo.bin": new Uint8Array([0, 1, 0]) },
};

describe("checkLocations", () => {
  it("keeps a candidate whose cited line exists, with the text of that line", async () => {
    const runtime = await runtimeFor([source]);

    const { kept, dropped } = await checkLocations([candidate("c_1", "src/a.ts", 2)], runtime);

    expect(dropped).toEqual([]);
    expect(kept).toHaveLength(1);
    expect(kept[0]).toMatchObject({ citedText: "two" });
    expect(kept[0]?.candidate.id).toBe("c_1");
  });

  it("attaches every line of a cited range", async () => {
    const runtime = await runtimeFor([source]);

    const { kept } = await checkLocations([candidate("c_1", "src/a.ts", 2, 3)], runtime);

    expect(kept[0]?.citedText).toBe("two\nthree");
  });

  it("drops a candidate citing a file that does not exist", async () => {
    const runtime = await runtimeFor([source]);

    const { kept, dropped } = await checkLocations([candidate("c_1", "src/ghost.ts", 1)], runtime);

    expect(kept).toEqual([]);
    expect(dropped).toEqual([
      {
        candidateId: "c_1",
        step: "location",
        action: "dropped",
        reason: "cites src/ghost.ts, which does not exist at the head commit",
      },
    ]);
  });

  it("drops a candidate citing a line past the end of the file, with both numbers", async () => {
    const runtime = await runtimeFor([source]);

    const { kept, dropped } = await checkLocations([candidate("c_1", "src/a.ts", 40)], runtime);

    expect(kept).toEqual([]);
    expect(dropped[0]?.reason).toBe("cites line 40, but src/a.ts has 4 lines");
  });

  it("drops a candidate whose range runs past the end of the file", async () => {
    const runtime = await runtimeFor([source]);

    const { dropped } = await checkLocations([candidate("c_1", "src/a.ts", 3, 9)], runtime);

    expect(dropped[0]?.reason).toBe("cites line 9, but src/a.ts has 4 lines");
  });

  it.each([
    ["a directory", "src"],
    ["a binary file", "logo.bin"],
  ])("drops a candidate citing %s", async (_label, path) => {
    const runtime = await runtimeFor([source]);

    const { kept, dropped } = await checkLocations([candidate("c_1", path, 1)], runtime);

    expect(kept).toEqual([]);
    expect(dropped[0]).toMatchObject({ candidateId: "c_1", step: "location", action: "dropped" });
  });

  it("reads each file once however many candidates cite it", async () => {
    const runtime = await runtimeFor([source]);
    const paths: string[] = [];
    const counting: Pick<Runtime, "readFile"> = {
      readFile: (path, options) => {
        paths.push(path);
        return runtime.readFile(path, options);
      },
    };

    await checkLocations(
      [
        candidate("c_1", "src/a.ts", 1),
        candidate("c_2", "src/a.ts", 2),
        candidate("c_3", "src/a.ts", 99),
      ],
      counting,
    );

    expect(paths).toEqual(["src/a.ts"]);
  });

  it("keeps a candidate past the cut of a truncated file, since the line cannot be checked", async () => {
    const runtime = await runtimeFor([{ files: { "big.txt": "0123456789\n".repeat(100) } }], 110);

    const { kept, dropped } = await checkLocations([candidate("c_1", "big.txt", 50)], runtime);

    expect(dropped).toEqual([]);
    expect(kept[0]).toMatchObject({ citedText: "" });
  });

  it("keeps the order of the candidates it was given", async () => {
    const runtime = await runtimeFor([source]);

    const { kept } = await checkLocations(
      [
        candidate("c_1", "src/a.ts", 4),
        candidate("c_2", "src/ghost.ts", 1),
        candidate("c_3", "src/a.ts", 1),
      ],
      runtime,
    );

    expect(kept.map((item) => item.candidate.id)).toEqual(["c_1", "c_3"]);
  });
});
