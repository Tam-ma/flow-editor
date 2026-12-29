import { execFileSync } from "node:child_process";
import { createHash, generateKeyPairSync, type KeyObject, randomBytes, sign } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { ASSETS, feed, INSTALLERS, RELEASE_FILES, sums } from "../scripts/release-manifest.ts";
import {
  assertOwnedWorkflowDraft,
  fetchLatestReleaseTag,
  type GitHubClient,
  type GitHubRelease,
  publishRelease,
  verifyTagPointsToSha,
  WORKFLOW_AUTHOR_LOGIN,
  WORKFLOW_DRAFT_MARKER,
} from "../scripts/release-publish.ts";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const SHA = "a".repeat(40);
const OTHER_SHA = "b".repeat(40);
const TAG_OBJ_SHA = "c".repeat(40);

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function throwaway(id = randomBytes(8)) {
  const { privateKey, publicKey: pub } = generateKeyPairSync("ed25519");
  const raw = Buffer.from(pub.export({ format: "jwk" }).x!, "base64url");
  const text = `untrusted comment: minisign public key: ${Buffer.from(id).reverse().toString("hex").toUpperCase()}\n${Buffer.concat([Buffer.from("Ed"), id, raw]).toString("base64")}\n`;
  return { id, privateKey, pub: Buffer.from(text).toString("base64") };
}

function signed(bytes: Buffer | string, key: { id: Buffer; privateKey: KeyObject }, file = "f") {
  const hash = createHash("blake2b512").update(bytes).digest();
  const sig = sign(null, hash, key.privateKey);
  const trusted = `timestamp:1767225600\tfile:${file}`;
  const global = sign(null, Buffer.concat([sig, Buffer.from(trusted)]), key.privateKey);
  const text = [
    "untrusted comment: signature from tauri secret key",
    Buffer.concat([Buffer.from("ED"), key.id, sig]).toString("base64"),
    `trusted comment: ${trusted}`,
    global.toString("base64"),
    "",
  ].join("\n");
  return Buffer.from(text).toString("base64");
}

const KEY = throwaway();

function makeReleaseDir(tag = "v0.2.0") {
  const dir = mkdtempSync(join(tmpdir(), "fe-publish-"));
  dirs.push(dir);
  for (const name of new Set([...Object.values(ASSETS), ...INSTALLERS])) {
    const data = `bytes of ${name} for ${tag}`;
    writeFileSync(join(dir, name), data);
    if (Object.values(ASSETS).includes(name))
      writeFileSync(join(dir, `${name}.sig`), signed(data, KEY, name));
  }
  const notesFile = join(dir, "..", `notes-${randomBytes(4).toString("hex")}.md`);
  writeFileSync(notesFile, `Release ${tag} notes.\n`);
  // Clean up notesFile with dir by keeping notes in a separate temp dir.
  const notesDir = mkdtempSync(join(tmpdir(), "fe-notes-"));
  dirs.push(notesDir);
  const cleanNotes = join(notesDir, "notes.md");
  writeFileSync(cleanNotes, `Release ${tag} notes.\n`);
  rmSync(notesFile, { force: true });
  writeFileSync(
    join(dir, "latest.json"),
    `${JSON.stringify(feed(dir, tag, `Release ${tag} notes.`, KEY.pub), null, 2)}\n`,
  );
  writeFileSync(join(dir, "SHA256SUMS.txt"), sums(dir));
  return { assetsDir: dir, notesFile: cleanNotes };
}

function jsonResponse(status: number, body: unknown, headers: Record<string, string> = {}) {
  return new Response(typeof body === "string" ? body : JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

function makeDraft(overrides: Partial<GitHubRelease> = {}): GitHubRelease {
  return {
    id: 42,
    tag_name: "v0.2.0",
    target_commitish: SHA,
    draft: true,
    prerelease: false,
    body: `Release notes.\n\n${WORKFLOW_DRAFT_MARKER}`,
    author: { login: WORKFLOW_AUTHOR_LOGIN },
    upload_url:
      "https://uploads.github.com/repos/Tam-ma/flow-editor/releases/42/assets{?name,label}",
    assets: [],
    ...overrides,
  };
}

/** Stateful fake GitHub REST API for end-to-end publishRelease testing. */
function makeMockGitHub(options: {
  tagSha?: string;
  annotatedTag?: boolean;
  existingReleases?: GitHubRelease[];
  latestResponse?: () => Response;
  /** Says yes to new notes, and keeps the old ones. */
  keepsNotes?: boolean;
  onRequest?: (method: string, url: string, state: MockState) => void;
}) {
  const assetBytes = new Map<number, Buffer>();
  let nextReleaseId = 100;
  let nextAssetId = 1000;
  const releases: GitHubRelease[] = (options.existingReleases ?? []).map((r) => structuredClone(r));
  const log: { method: string; url: string; body?: unknown }[] = [];
  const state: MockState = {
    tagSha: options.tagSha ?? SHA,
    releases,
    assetBytes,
    log,
  };

  const client: GitHubClient = {
    repo: "Tam-ma/flow-editor",
    token: "test-token",
    fetch: async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = (init?.method ?? "GET").toUpperCase();
      options.onRequest?.(method, url, state);
      const parsed = new URL(url);
      const path = parsed.pathname;

      if (method === "GET" && path.startsWith("/repos/Tam-ma/flow-editor/git/ref/tags/")) {
        log.push({ method, url });
        if (options.annotatedTag) {
          return jsonResponse(200, { object: { type: "tag", sha: TAG_OBJ_SHA } });
        }
        return jsonResponse(200, { object: { type: "commit", sha: state.tagSha } });
      }

      if (method === "GET" && path === `/repos/Tam-ma/flow-editor/git/tags/${TAG_OBJ_SHA}`) {
        log.push({ method, url });
        return jsonResponse(200, { object: { type: "commit", sha: state.tagSha } });
      }

      if (method === "GET" && path === "/repos/Tam-ma/flow-editor/releases/latest") {
        log.push({ method, url });
        if (options.latestResponse) return options.latestResponse();
        return jsonResponse(404, { message: "Not Found" });
      }

      if (method === "GET" && path === "/repos/Tam-ma/flow-editor/releases") {
        log.push({ method, url });
        const page = Number(parsed.searchParams.get("page") ?? "1");
        return jsonResponse(200, page === 1 ? state.releases : []);
      }

      if (method === "POST" && path === "/repos/Tam-ma/flow-editor/releases") {
        const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
        log.push({ method, url, body });
        const id = ++nextReleaseId;
        const created: GitHubRelease = {
          id,
          tag_name: String(body.tag_name),
          target_commitish: String(body.target_commitish),
          draft: Boolean(body.draft),
          prerelease: Boolean(body.prerelease),
          body: typeof body.body === "string" ? body.body : null,
          author: { login: WORKFLOW_AUTHOR_LOGIN },
          upload_url: `https://uploads.github.com/repos/Tam-ma/flow-editor/releases/${id}/assets{?name,label}`,
          assets: [],
        };
        state.releases.push(created);
        return jsonResponse(201, created);
      }

      const relMatch = /^\/repos\/Tam-ma\/flow-editor\/releases\/(\d+)$/.exec(path);
      if (relMatch) {
        const id = Number(relMatch[1]);
        const found = state.releases.find((r) => r.id === id);
        if (!found) return jsonResponse(404, { message: "Not Found" });
        if (method === "GET") {
          log.push({ method, url });
          return jsonResponse(200, found);
        }
        if (method === "PATCH") {
          const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
          log.push({ method, url, body });
          if (typeof body.draft === "boolean") found.draft = body.draft;
          if (typeof body.body === "string" && !options.keepsNotes) found.body = body.body;
          return jsonResponse(200, found);
        }
      }

      const uploadMatch = /^\/repos\/Tam-ma\/flow-editor\/releases\/(\d+)\/assets$/.exec(path);
      if (method === "POST" && uploadMatch) {
        const id = Number(uploadMatch[1]);
        const found = state.releases.find((r) => r.id === id);
        if (!found) return jsonResponse(404, { message: "Not Found" });
        const name = parsed.searchParams.get("name") ?? "";
        log.push({ method, url });
        if (found.assets.some((a) => a.name === name)) {
          return jsonResponse(422, {
            message: "Validation Failed",
            errors: [{ code: "already_exists" }],
          });
        }
        const bytes = Buffer.from(init?.body as Uint8Array);
        const assetId = ++nextAssetId;
        const digest = `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
        assetBytes.set(assetId, bytes);
        const asset = { id: assetId, name, size: bytes.length, state: "uploaded", digest };
        found.assets.push(asset);
        return jsonResponse(201, asset);
      }

      const assetMatch = /^\/repos\/Tam-ma\/flow-editor\/releases\/assets\/(\d+)$/.exec(path);
      if (assetMatch) {
        const assetId = Number(assetMatch[1]);
        log.push({ method, url });
        if (method === "DELETE") {
          for (const rel of state.releases) {
            const idx = rel.assets.findIndex((a) => a.id === assetId);
            if (idx >= 0) {
              rel.assets.splice(idx, 1);
              assetBytes.delete(assetId);
              return new Response(null, { status: 204 });
            }
          }
          return jsonResponse(404, { message: "Not Found" });
        }
        if (method === "GET") {
          const bytes = assetBytes.get(assetId);
          if (!bytes) return jsonResponse(404, { message: "Not Found" });
          // Simulate GitHub's 302 redirect to an object store URL.
          return new Response(null, {
            status: 302,
            headers: { location: `https://objects.githubusercontent.example/asset/${assetId}` },
          });
        }
      }

      const blobMatch = /^\/asset\/(\d+)$/.exec(path);
      if (
        method === "GET" &&
        parsed.hostname === "objects.githubusercontent.example" &&
        blobMatch
      ) {
        const headers = new Headers(init?.headers);
        if (headers.has("authorization")) {
          return new Response("Authorization header must not be sent to blob redirect", {
            status: 400,
          });
        }
        const bytes = assetBytes.get(Number(blobMatch[1]));
        if (!bytes) return new Response("Not Found", { status: 404 });
        return new Response(new Uint8Array(bytes), { status: 200 });
      }

      throw new Error(`Unexpected mock request: ${method} ${url}`);
    },
  };

  return { client, state };
}

interface MockState {
  tagSha: string;
  releases: GitHubRelease[];
  assetBytes: Map<number, Buffer>;
  log: { method: string; url: string; body?: unknown }[];
}

describe("fetchLatestReleaseTag", () => {
  const clientWith = (fetchFn: GitHubClient["fetch"]): GitHubClient => ({
    repo: "Tam-ma/flow-editor",
    token: "test-token",
    fetch: fetchFn,
  });

  it("parses tag_name strictly on HTTP 200", async () => {
    const tag = await fetchLatestReleaseTag(
      clientWith(async () => jsonResponse(200, { tag_name: "v0.1.3" })),
    );
    expect(tag).toBe("v0.1.3");
  });

  it("returns null on HTTP 404 Not Found (first release on the repo)", async () => {
    const tag = await fetchLatestReleaseTag(
      clientWith(async () => jsonResponse(404, { message: "Not Found" })),
    );
    expect(tag).toBeNull();
  });

  it("rejects HTTP 404 when the body is not a confirmed GitHub Not Found response", async () => {
    await expect(
      fetchLatestReleaseTag(
        clientWith(async () => new Response("<html>proxy 404</html>", { status: 404 })),
      ),
    ).rejects.toThrow();
  });

  it("rejects malformed or invalid tag_name on HTTP 200", async () => {
    await expect(
      fetchLatestReleaseTag(clientWith(async () => jsonResponse(200, { tag_name: "not-semver" }))),
    ).rejects.toThrow();
    await expect(
      fetchLatestReleaseTag(clientWith(async () => jsonResponse(200, {}))),
    ).rejects.toThrow();
    await expect(
      fetchLatestReleaseTag(clientWith(async () => new Response("not json", { status: 200 }))),
    ).rejects.toThrow();
  });

  it("fails loudly on HTTP 500 or transport error instead of falling back to Latest", async () => {
    await expect(
      fetchLatestReleaseTag(clientWith(async () => jsonResponse(500, { message: "Server Error" }))),
    ).rejects.toThrow(/500/);
    await expect(
      fetchLatestReleaseTag(
        clientWith(async () => {
          throw new Error("ECONNRESET");
        }),
      ),
    ).rejects.toThrow("ECONNRESET");
  });
});

describe("assertOwnedWorkflowDraft", () => {
  it("accepts a draft created by github-actions[bot] for the exact tag and commit with the marker", () => {
    expect(() => assertOwnedWorkflowDraft(makeDraft(), "v0.2.0", SHA)).not.toThrow();
  });

  it("rejects a draft retagged to a different tag_name even when author, commit, and marker match", () => {
    expect(() =>
      assertOwnedWorkflowDraft(makeDraft({ tag_name: "v0.9.9" }), "v0.2.0", SHA),
    ).toThrow(/tag_name/i);
  });

  it("rejects a draft created by a human even when it carries the workflow marker", () => {
    expect(() =>
      assertOwnedWorkflowDraft(makeDraft({ author: { login: "alice" } }), "v0.2.0", SHA),
    ).toThrow(/author/i);
    expect(() => assertOwnedWorkflowDraft(makeDraft({ author: null }), "v0.2.0", SHA)).toThrow(
      /author/i,
    );
  });

  it("rejects a draft targeting a different commit SHA", () => {
    expect(() =>
      assertOwnedWorkflowDraft(makeDraft({ target_commitish: OTHER_SHA }), "v0.2.0", SHA),
    ).toThrow(/target_commitish/i);
  });

  it("rejects a published release, a prerelease, or a draft missing the marker", () => {
    expect(() => assertOwnedWorkflowDraft(makeDraft({ draft: false }), "v0.2.0", SHA)).toThrow(
      /draft/i,
    );
    expect(() => assertOwnedWorkflowDraft(makeDraft({ prerelease: true }), "v0.2.0", SHA)).toThrow(
      /prerelease/i,
    );
    expect(() =>
      assertOwnedWorkflowDraft(makeDraft({ body: "no marker here" }), "v0.2.0", SHA),
    ).toThrow(/marker/i);
  });
});

describe("verifyTagPointsToSha", () => {
  it("accepts lightweight and annotated tags pointing to the built commit SHA", async () => {
    const light = makeMockGitHub({ tagSha: SHA });
    await expect(verifyTagPointsToSha(light.client, "v0.2.0", SHA)).resolves.toBeUndefined();

    const annotated = makeMockGitHub({ tagSha: SHA, annotatedTag: true });
    await expect(verifyTagPointsToSha(annotated.client, "v0.2.0", SHA)).resolves.toBeUndefined();
  });

  it("rejects when the tag resolves to a different commit SHA", async () => {
    const moved = makeMockGitHub({ tagSha: OTHER_SHA });
    await expect(verifyTagPointsToSha(moved.client, "v0.2.0", SHA)).rejects.toThrow(OTHER_SHA);
  });
});

describe("publishRelease", () => {
  it("publishes the first release when /releases/latest returns 404, marking it Latest", async () => {
    const { assetsDir, notesFile } = makeReleaseDir("v0.2.0");
    const { client, state } = makeMockGitHub({
      tagSha: SHA,
      latestResponse: () => jsonResponse(404, { message: "Not Found" }),
    });

    const result = await publishRelease({
      client,
      tag: "v0.2.0",
      expectedSha: SHA,
      assetsDir,
      notesFile,
      pubkey: KEY.pub,
    });

    expect(result.makeLatest).toBe("true");
    expect(state.releases).toHaveLength(1);
    expect(state.releases[0]?.draft).toBe(false);
    expect(state.releases[0]?.target_commitish).toBe(SHA);
    expect(state.releases[0]?.assets.map((a) => a.name).sort()).toEqual([...RELEASE_FILES].sort());
    const patch = state.log.find((e) => e.method === "PATCH");
    expect(patch?.body).toEqual({
      draft: false,
      make_latest: "true",
      body: state.releases[0]?.body,
    });
  });

  it("resumes an owned workflow draft, clears stale assets by ID, and marks Latest false when a newer release exists", async () => {
    const { assetsDir, notesFile } = makeReleaseDir("v0.2.0");
    const existing = makeDraft({
      id: 77,
      assets: [{ id: 501, name: "stale.bin", size: 5, state: "uploaded" }],
    });
    const { client, state } = makeMockGitHub({
      tagSha: SHA,
      existingReleases: [existing],
      latestResponse: () => jsonResponse(200, { tag_name: "v0.3.0" }),
    });

    const result = await publishRelease({
      client,
      tag: "v0.2.0",
      expectedSha: SHA,
      assetsDir,
      notesFile,
      pubkey: KEY.pub,
    });

    expect(result).toEqual({ releaseId: 77, makeLatest: "false" });
    expect(state.log.some((e) => e.method === "DELETE" && e.url.endsWith("/assets/501"))).toBe(
      true,
    );
    expect(state.releases[0]?.assets.map((a) => a.name).sort()).toEqual([...RELEASE_FILES].sort());
    // Its page says the notes of this run, as `latest.json` does, before anything is uploaded.
    const notes = `Release v0.2.0 notes.\n\n${WORKFLOW_DRAFT_MARKER}`;
    expect(state.releases[0]?.body).toBe(notes);
    const patches = state.log.filter((e) => e.method === "PATCH");
    expect(patches.map((e) => e.body)).toEqual([
      { body: notes },
      { draft: false, body: notes, make_latest: "false" },
    ]);
    const first = (method: string) => state.log.findIndex((e) => e.method === method);
    expect(first("PATCH")).toBeLessThan(first("POST"));
  });

  it("leaves the notes of a resumed draft that has them, also with other line ends", async () => {
    const { assetsDir, notesFile } = makeReleaseDir("v0.2.0");
    const body = `Release v0.2.0 notes.\r\n\r\n${WORKFLOW_DRAFT_MARKER}`;
    const { client, state } = makeMockGitHub({ existingReleases: [makeDraft({ body })] });
    const run = { client, tag: "v0.2.0", expectedSha: SHA, assetsDir, notesFile };
    await publishRelease({ ...run, pubkey: KEY.pub });
    expect(state.log.filter((e) => e.method === "PATCH")).toHaveLength(1);
  });

  it("publishes nothing when the notes change before the end", async () => {
    const { assetsDir, notesFile } = makeReleaseDir("v0.2.0");
    const { client, state } = makeMockGitHub({
      onRequest(method, url, st) {
        if (method !== "GET" || !url.endsWith("/releases/latest")) return;
        st.releases[0]!.body = `Something else.\n\n${WORKFLOW_DRAFT_MARKER}`;
      },
    });
    const run = { client, tag: "v0.2.0", expectedSha: SHA, assetsDir, notesFile };
    await expect(publishRelease({ ...run, pubkey: KEY.pub })).rejects.toThrow(/notes .* changed/);
    expect(state.releases[0]?.draft).toBe(true);
  });

  it("publishes its own notes, also when they change after the last look", async () => {
    const { assetsDir, notesFile } = makeReleaseDir("v0.2.0");
    const { client, state } = makeMockGitHub({
      onRequest(method, _url, st) {
        if (method === "PATCH") st.releases[0]!.body = "Something else.";
      },
    });
    const run = { client, tag: "v0.2.0", expectedSha: SHA, assetsDir, notesFile };
    await publishRelease({ ...run, pubkey: KEY.pub });
    expect(state.releases[0]).toMatchObject({
      draft: false,
      body: `Release v0.2.0 notes.\n\n${WORKFLOW_DRAFT_MARKER}`,
    });
  });

  it("takes a file of notes with other line ends", async () => {
    const { assetsDir, notesFile } = makeReleaseDir("v0.2.0");
    writeFileSync(notesFile, "one\r\ntwo\r\n");
    const { client, state } = makeMockGitHub({ existingReleases: [makeDraft()] });
    const run = { client, tag: "v0.2.0", expectedSha: SHA, assetsDir, notesFile };
    await publishRelease({ ...run, pubkey: KEY.pub });
    expect(state.releases[0]?.body).toBe(`one\ntwo\n\n${WORKFLOW_DRAFT_MARKER}`);
  });

  it("uploads and publishes nothing when a resumed draft does not take the notes", async () => {
    const { assetsDir, notesFile } = makeReleaseDir("v0.2.0");
    const { client, state } = makeMockGitHub({
      existingReleases: [makeDraft()],
      keepsNotes: true,
    });
    const run = { client, tag: "v0.2.0", expectedSha: SHA, assetsDir, notesFile };
    await expect(publishRelease({ ...run, pubkey: KEY.pub })).rejects.toThrow(/take the notes/);
    expect(state.log.some((e) => e.method === "POST")).toBe(false);
    expect(state.releases[0]?.draft).toBe(true);
  });

  it("refuses a manually created draft even when its body carries the workflow marker", async () => {
    const { assetsDir, notesFile } = makeReleaseDir("v0.2.0");
    const { client, state } = makeMockGitHub({
      tagSha: SHA,
      existingReleases: [makeDraft({ id: 88, author: { login: "someone" } })],
    });

    await expect(
      publishRelease({
        client,
        tag: "v0.2.0",
        expectedSha: SHA,
        assetsDir,
        notesFile,
        pubkey: KEY.pub,
      }),
    ).rejects.toThrow(/author/i);

    expect(state.log.some((e) => ["POST", "DELETE", "PATCH"].includes(e.method))).toBe(false);
  });

  it("aborts if the draft is published externally between check and upload", async () => {
    const { assetsDir, notesFile } = makeReleaseDir("v0.2.0");
    let uploads = 0;
    const { client, state } = makeMockGitHub({
      tagSha: SHA,
      existingReleases: [makeDraft({ id: 91 })],
      onRequest(method, url, st) {
        if (method === "POST" && url.includes("/assets?name=")) {
          uploads++;
          if (uploads === 1) {
            // Someone publishes the draft right after the first upload completes!
            st.releases[0]!.draft = false;
          }
        }
      },
    });

    await expect(
      publishRelease({
        client,
        tag: "v0.2.0",
        expectedSha: SHA,
        assetsDir,
        notesFile,
        pubkey: KEY.pub,
      }),
    ).rejects.toThrow(/draft/i);

    expect(uploads).toBe(1);
    // It was given its notes before, and is not touched any more.
    const patches = state.log.filter((e) => e.method === "PATCH");
    expect(patches.map((e) => Object.keys(e.body as object))).toEqual([["body"]]);
  });

  it("aborts without publishing if the tag moves mid-publish before finalization", async () => {
    const { assetsDir, notesFile } = makeReleaseDir("v0.2.0");
    let tagChecks = 0;
    const { client, state } = makeMockGitHub({
      tagSha: SHA,
      onRequest(method, url, st) {
        if (method === "GET" && url.includes("/git/ref/tags/")) {
          tagChecks++;
          // Move the tag before the final pre-publish verification.
          if (tagChecks >= 3) st.tagSha = OTHER_SHA;
        }
      },
    });

    await expect(
      publishRelease({
        client,
        tag: "v0.2.0",
        expectedSha: SHA,
        assetsDir,
        notesFile,
        pubkey: KEY.pub,
      }),
    ).rejects.toThrow(OTHER_SHA);

    expect(state.log.some((e) => e.method === "PATCH")).toBe(false);
    expect(state.releases[0]?.draft).toBe(true);
  });

  it("fails loudly and leaves draft unpublished when /releases/latest returns HTTP 500", async () => {
    const { assetsDir, notesFile } = makeReleaseDir("v0.2.0");
    const { client, state } = makeMockGitHub({
      tagSha: SHA,
      latestResponse: () => jsonResponse(500, { message: "Internal Server Error" }),
    });

    await expect(
      publishRelease({
        client,
        tag: "v0.2.0",
        expectedSha: SHA,
        assetsDir,
        notesFile,
        pubkey: KEY.pub,
      }),
    ).rejects.toThrow(/500/);

    expect(state.log.some((e) => e.method === "PATCH")).toBe(false);
    expect(state.releases[0]?.draft).toBe(true);
  });

  it("aborts if a resumed draft is retagged after discovery before deleting or uploading assets", async () => {
    const { assetsDir, notesFile } = makeReleaseDir("v0.2.0");
    const existing = makeDraft({
      id: 95,
      assets: [{ id: 601, name: "stale.bin", size: 5, state: "uploaded" }],
    });
    const { client, state } = makeMockGitHub({
      tagSha: SHA,
      existingReleases: [existing],
      onRequest(method, url, st) {
        if (method === "GET" && url.endsWith("/releases/95")) {
          // Draft was retagged externally while keeping author, marker, and target_commitish.
          st.releases[0]!.tag_name = "v0.9.9";
        }
      },
    });

    await expect(
      publishRelease({
        client,
        tag: "v0.2.0",
        expectedSha: SHA,
        assetsDir,
        notesFile,
        pubkey: KEY.pub,
      }),
    ).rejects.toThrow(/tag_name/i);

    expect(state.log.some((e) => ["POST", "DELETE", "PATCH"].includes(e.method))).toBe(false);
  });

  it("aborts without publishing if a draft asset is removed or replaced before final PATCH", async () => {
    // Case A: an asset is removed right before the final pre-PATCH draft check.
    {
      const { assetsDir, notesFile } = makeReleaseDir("v0.2.0");
      const { client, state } = makeMockGitHub({
        tagSha: SHA,
        latestResponse: () => jsonResponse(404, { message: "Not Found" }),
        onRequest(method, url, st) {
          if (method === "GET" && url.endsWith("/releases/latest")) {
            st.releases[0]!.assets.pop();
          }
        },
      });

      await expect(
        publishRelease({
          client,
          tag: "v0.2.0",
          expectedSha: SHA,
          assetsDir,
          notesFile,
          pubkey: KEY.pub,
        }),
      ).rejects.toThrow(/assets/i);

      expect(state.log.some((e) => e.method === "PATCH")).toBe(false);
      expect(state.releases[0]?.draft).toBe(true);
    }

    // Case B: an asset is replaced with a different ID (same name & size) before final PATCH.
    {
      const { assetsDir, notesFile } = makeReleaseDir("v0.2.0");
      const { client, state } = makeMockGitHub({
        tagSha: SHA,
        latestResponse: () => jsonResponse(404, { message: "Not Found" }),
        onRequest(method, url, st) {
          if (method === "GET" && url.endsWith("/releases/latest")) {
            const first = st.releases[0]!.assets[0]!;
            st.releases[0]!.assets[0] = { ...first, id: first.id + 9999 };
          }
        },
      });

      await expect(
        publishRelease({
          client,
          tag: "v0.2.0",
          expectedSha: SHA,
          assetsDir,
          notesFile,
          pubkey: KEY.pub,
        }),
      ).rejects.toThrow(/id/i);

      expect(state.log.some((e) => e.method === "PATCH")).toBe(false);
      expect(state.releases[0]?.draft).toBe(true);
    }
  });

  it("aborts without publishing if the tag moves during /releases/latest lookup", async () => {
    const { assetsDir, notesFile } = makeReleaseDir("v0.2.0");
    const { client, state } = makeMockGitHub({
      tagSha: SHA,
      latestResponse: () => {
        // Tag moves while /releases/latest is being resolved.
        state.tagSha = OTHER_SHA;
        return jsonResponse(200, { tag_name: "v0.1.0" });
      },
    });

    await expect(
      publishRelease({
        client,
        tag: "v0.2.0",
        expectedSha: SHA,
        assetsDir,
        notesFile,
        pubkey: KEY.pub,
      }),
    ).rejects.toThrow(OTHER_SHA);

    expect(state.log.some((e) => e.method === "PATCH")).toBe(false);
    expect(state.releases[0]?.draft).toBe(true);
  });

  it("aborts without publishing if a previously verified asset digest disappears before final PATCH", async () => {
    for (const disappeared of [null, ""] as const) {
      const { assetsDir, notesFile } = makeReleaseDir("v0.2.0");
      const { client, state } = makeMockGitHub({
        tagSha: SHA,
        latestResponse: () => jsonResponse(404, { message: "Not Found" }),
        onRequest(method, url, st) {
          if (method === "GET" && url.endsWith("/releases/latest")) {
            const first = st.releases[0]!.assets[0]!;
            st.releases[0]!.assets[0] = { ...first, digest: disappeared };
          }
        },
      });

      await expect(
        publishRelease({
          client,
          tag: "v0.2.0",
          expectedSha: SHA,
          assetsDir,
          notesFile,
          pubkey: KEY.pub,
        }),
      ).rejects.toThrow(/digest/i);

      expect(state.log.some((e) => e.method === "PATCH")).toBe(false);
      expect(state.releases[0]?.draft).toBe(true);
    }
  });

  it("aborts immediately when an upload response returns a mismatched digest even if later GETs look valid", async () => {
    const { assetsDir, notesFile } = makeReleaseDir("v0.2.0");
    const { client: baseClient, state } = makeMockGitHub({
      tagSha: SHA,
      latestResponse: () => jsonResponse(404, { message: "Not Found" }),
    });
    let uploadPosts = 0;
    const client: GitHubClient = {
      ...baseClient,
      fetch: async (input, init) => {
        const res = await baseClient.fetch(input, init);
        const url = typeof input === "string" ? input : input.toString();
        const method = (init?.method ?? "GET").toUpperCase();
        if (method === "POST" && url.includes("/assets?name=") && res.status === 201) {
          uploadPosts++;
          if (uploadPosts === 1) {
            // Return a mismatched digest in the POST upload response while mock state keeps the valid digest.
            const asset = (await res.json()) as Record<string, unknown>;
            return jsonResponse(201, { ...asset, digest: `sha256:${"0".repeat(64)}` });
          }
        }
        return res;
      },
    };

    await expect(
      publishRelease({
        client,
        tag: "v0.2.0",
        expectedSha: SHA,
        assetsDir,
        notesFile,
        pubkey: KEY.pub,
      }),
    ).rejects.toThrow(/digest/i);

    expect(uploadPosts).toBe(1);
    expect(state.log.some((e) => e.method === "PATCH")).toBe(false);
    expect(state.releases[0]?.draft).toBe(true);
  });

  it("aborts if an asset digest observed on an intermediate step-6 GET disappears before step 7 or 9", async () => {
    const { assetsDir, notesFile } = makeReleaseDir("v0.2.0");
    const { client: baseClient, state } = makeMockGitHub({
      tagSha: SHA,
      latestResponse: () => jsonResponse(404, { message: "Not Found" }),
    });
    let firstAssetDigest: string | null = null;
    let draftGetsWithFirstAsset = 0;
    const client: GitHubClient = {
      ...baseClient,
      fetch: async (input, init) => {
        const res = await baseClient.fetch(input, init);
        const url = typeof input === "string" ? input : input.toString();
        const method = (init?.method ?? "GET").toUpperCase();
        if (method === "POST" && url.includes("/assets?name=") && res.status === 201) {
          // Upload response omits digest.
          const asset = (await res.json()) as Record<string, unknown>;
          if (firstAssetDigest === null && typeof asset.digest === "string") {
            firstAssetDigest = asset.digest;
          }
          return jsonResponse(201, { ...asset, digest: null });
        }
        if (
          method === "GET" &&
          /\/releases\/\d+$/.test(new URL(url).pathname) &&
          res.status === 200
        ) {
          const rel = (await res.json()) as GitHubRelease;
          if (rel.assets.length > 0) {
            draftGetsWithFirstAsset++;
            // First intermediate step-6 GET returns the valid digest for asset 0;
            // later GETs (step 7 / step 9) drop it to null!
            const assets = rel.assets.map((a, idx) =>
              idx === 0
                ? { ...a, digest: draftGetsWithFirstAsset === 1 ? firstAssetDigest : null }
                : { ...a, digest: null },
            );
            return jsonResponse(200, { ...rel, assets });
          }
          return jsonResponse(200, rel);
        }
        return res;
      },
    };

    await expect(
      publishRelease({
        client,
        tag: "v0.2.0",
        expectedSha: SHA,
        assetsDir,
        notesFile,
        pubkey: KEY.pub,
      }),
    ).rejects.toThrow(/digest/i);

    expect(state.log.some((e) => e.method === "PATCH")).toBe(false);
    expect(state.releases[0]?.draft).toBe(true);
  });
});

/** The step itself runs, as it stands in the workflow. The runners that have no bash don't run it. */
describe.skipIf(process.platform === "win32")(
  "the notes of a release, as release.yml makes them",
  () => {
    const workflow = readFileSync(join(ROOT, ".github/workflows/release.yml"), "utf8");
    const step = workflow.slice(workflow.indexOf("- name: the notes\n"));
    const script = step
      .slice(step.indexOf("run: |\n") + "run: |\n".length)
      .split("\n")
      .slice(0, -1);
    const end = script.findIndex((l) => l !== "" && !l.startsWith("          "));
    const run = script.slice(0, end).map((l) => l.slice(10));

    /** A made-up repository with a tag and two commits after it, and the notes made in it. */
    function make(written: string | null, event = "push") {
      const dir = mkdtempSync(join(tmpdir(), "fe-notes-"));
      dirs.push(dir);
      const git = (...args: string[]) =>
        execFileSync(
          "git",
          [
            "-c",
            "user.name=a",
            "-c",
            "user.email=a@example.invalid",
            "-c",
            "commit.gpgsign=false",
            ...args,
          ],
          { cwd: dir, encoding: "utf8" },
        ).trim();
      git("init", "-q");
      git("commit", "-q", "--allow-empty", "-m", "Before the last release");
      git("-c", "tag.gpgsign=false", "tag", "v0.1.0");
      git("commit", "-q", "--allow-empty", "-m", "Draw the arrows");
      git("commit", "-q", "--allow-empty", "-m", "Say why it waits");
      if (written !== null) {
        const notes = join(dir, "apps/flow-editor/release-notes");
        mkdirSync(notes, { recursive: true });
        writeFileSync(join(notes, "v0.2.0.md"), written);
      }
      execFileSync("bash", ["-c", run.join("\n")], {
        cwd: dir,
        stdio: "pipe",
        env: { ...process.env, TAG: "v0.2.0", EVENT: event, GITHUB_SHA: git("rev-parse", "HEAD") },
      });
      return readFileSync(join(dir, "notes.md"), "utf8");
    }

    it("are what the file of this tag says", () => {
      expect(run[0]).toBe("set -euo pipefail");
      expect(make("# Made up\n\nWhat is new.\n")).toBe("# Made up\n\nWhat is new.\n");
    });

    it("are the commits since the last release without such a file", () => {
      expect(make(null)).toBe(
        "Tamma Flow Editor v0.2.0.\n\n- Say why it waits\n- Draw the arrows\n",
      );
    });

    it("are not made from a file that says nothing", () => {
      let ended: { status?: number; stdout?: Buffer } = {};
      try {
        make(" \n\n");
      } catch (e) {
        ended = e as typeof ended;
      }
      expect(ended.status).toBe(1);
      expect(String(ended.stdout)).toContain("v0.2.0.md says nothing");
    });

    it("are made up in a dry run, whatever the file says", () => {
      expect(make("What is new.\n", "pull_request")).toContain("Made-up notes of a dry run");
    });
  },
);

describe("release.yml hardening", () => {
  const workflow = readFileSync(join(ROOT, ".github/workflows/release.yml"), "utf8");

  it("brings only Node (no bundled Lite runner), matching #38 installers.yml", () => {
    expect(workflow).toContain("bring the Node Lite's runner runs on, as pinned");
    expect(workflow).not.toContain("bring Lite's runner and its Node");
  });

  it("serializes publish jobs across all tags with a shared FIFO concurrency queue", () => {
    const publishSection = workflow.slice(workflow.indexOf("\n  publish:"));
    expect(publishSection).toMatch(
      /concurrency:\s*\n\s+group:\s*release-publish\s*\n\s+cancel-in-progress:\s*false\s*\n\s+queue:\s*max/,
    );
  });

  it("checks that a pushed tag commit is an ancestor of origin/main before signing jobs run", () => {
    const versionSection = workflow.slice(
      workflow.indexOf("\n  version:"),
      workflow.indexOf("\n  throwaway-key:"),
    );
    expect(versionSection).toContain("git merge-base --is-ancestor");
    expect(versionSection).toContain("origin/main");
  });

  it("pins every action to a full 40-character commit SHA", () => {
    const uses = [...workflow.matchAll(/^\s*-?\s*uses:\s*(\S+)/gm)].map((m) => m[1]!);
    expect(uses.length).toBeGreaterThan(0);
    for (const ref of uses) {
      expect(ref, ref).toMatch(/@[0-9a-f]{40}$/);
    }
  });
});
