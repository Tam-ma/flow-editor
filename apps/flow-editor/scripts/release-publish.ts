/**
 * Hardened GitHub Release publisher for `.github/workflows/release.yml`.
 *
 * Operates strictly by numeric release ID over the GitHub REST API (never `gh release upload
 * --clobber` by tag name), verifies draft ownership and `target_commitish` before every mutating
 * step, re-verifies that `refs/tags/<tag>` still points to the built commit SHA before upload and
 * before finalization, downloads and verifies every uploaded asset against the signed manifest,
 * and checks `/releases/latest` HTTP status explicitly so a first release (404) becomes Latest
 * while any error (5xx, malformed body, network failure) fails loudly.
 *
 *   node apps/flow-editor/scripts/release-publish.ts <assets-dir> <tag> <notes-file> <expected-sha> [<pubkey-file>]
 */
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { checkRelease, marksLatest, RELEASE_FILES, versionOf } from "./release-manifest.ts";

export const WORKFLOW_DRAFT_MARKER = "<!-- a draft of the release workflow (release.yml) -->";
export const WORKFLOW_AUTHOR_LOGIN = "github-actions[bot]";

const SHA_RE = /^[0-9a-f]{40}$/;

export interface ReleaseAsset {
  id: number;
  name: string;
  size: number;
  state: string;
  digest?: string | null;
}

export interface GitHubRelease {
  id: number;
  tag_name: string;
  target_commitish: string;
  draft: boolean;
  prerelease: boolean;
  body: string | null;
  author: { login: string } | null;
  upload_url: string;
  assets: ReleaseAsset[];
}

export type FetchLike = (input: string | URL, init?: RequestInit) => Promise<Response>;

export interface GitHubClient {
  repo: string;
  token: string;
  fetch: FetchLike;
  apiBase?: string;
  uploadBase?: string;
}

function apiHeaders(token: string, accept = "application/vnd.github+json"): Record<string, string> {
  return {
    Authorization: `Bearer ${token}`,
    Accept: accept,
    "X-GitHub-Api-Version": "2022-11-28",
    "User-Agent": "flow-editor-release",
  };
}

function apiBaseOf(client: GitHubClient): string {
  return (client.apiBase ?? "https://api.github.com").replace(/\/+$/, "");
}

function uploadBaseOf(client: GitHubClient): string {
  return (client.uploadBase ?? "https://uploads.github.com").replace(/\/+$/, "");
}

async function parseJsonBody(res: Response, context: string): Promise<unknown> {
  const text = await res.text();
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new Error(`${context}: expected JSON body (HTTP ${res.status})`);
  }
}

async function apiJson<T>(
  client: GitHubClient,
  method: string,
  path: string,
  body?: unknown,
): Promise<T> {
  const url = `${apiBaseOf(client)}${path}`;
  const headers = apiHeaders(client.token);
  const init: RequestInit = { method, headers };
  if (body !== undefined) {
    headers["Content-Type"] = "application/json";
    init.body = JSON.stringify(body);
  }
  const res = await client.fetch(url, init);
  if (!res.ok) {
    const snippet = (await res.text().catch(() => "")).slice(0, 300);
    throw new Error(`GitHub API ${method} ${path} failed with HTTP ${res.status}: ${snippet}`);
  }
  return (await parseJsonBody(res, `GitHub API ${method} ${path}`)) as T;
}

const plain = (text: string): string => text.replaceAll("\r\n", "\n");

/** Whether its page says this. GitHub may give the text back with its own line ends. */
const says = (release: GitHubRelease, body: string): boolean => plain(release.body ?? "") === body;

/**
 * Validates that an existing release is a draft owned by this workflow for `expectedTag` and
 * `expectedSha`. Throws with a specific reason if any ownership or state invariant does not hold.
 */
export function assertOwnedWorkflowDraft(
  release: GitHubRelease,
  expectedTag: string,
  expectedSha: string,
  marker = WORKFLOW_DRAFT_MARKER,
): void {
  if (release.tag_name !== expectedTag) {
    throw new Error(
      `release ${release.id} tag_name is "${release.tag_name}", expected "${expectedTag}"`,
    );
  }
  if (!release.draft) {
    throw new Error(`release ${release.id} (${release.tag_name}) is not a draft`);
  }
  if (release.prerelease) {
    throw new Error(`release ${release.id} (${release.tag_name}) is a prerelease`);
  }
  const login = release.author?.login ?? "";
  if (login !== WORKFLOW_AUTHOR_LOGIN) {
    throw new Error(
      `release ${release.id} (${release.tag_name}) author is "${login || "(unknown)"}", expected "${WORKFLOW_AUTHOR_LOGIN}"`,
    );
  }
  if (release.target_commitish !== expectedSha) {
    throw new Error(
      `release ${release.id} (${release.tag_name}) target_commitish is "${release.target_commitish}", expected "${expectedSha}"`,
    );
  }
  if (typeof release.body !== "string" || !release.body.includes(marker)) {
    throw new Error(
      `release ${release.id} (${release.tag_name}) body does not contain the workflow draft marker`,
    );
  }
}

/**
 * Resolves `refs/tags/<tag>` to its underlying commit SHA, peeling annotated tag objects.
 */
export async function resolveTagCommitSha(client: GitHubClient, tag: string): Promise<string> {
  const refPath = `/repos/${client.repo}/git/ref/tags/${encodeURIComponent(tag)}`;
  const ref = await apiJson<{ object?: { type?: string; sha?: string } }>(client, "GET", refPath);
  let obj = ref.object;
  for (let depth = 0; depth < 10 && obj?.type === "tag"; depth++) {
    if (!obj.sha || !SHA_RE.test(obj.sha)) {
      throw new Error(`tag ${tag} points to invalid tag object SHA "${obj.sha ?? ""}"`);
    }
    const tagObj = await apiJson<{ object?: { type?: string; sha?: string } }>(
      client,
      "GET",
      `/repos/${client.repo}/git/tags/${obj.sha}`,
    );
    obj = tagObj.object;
  }
  if (obj?.type !== "commit" || !obj.sha || !SHA_RE.test(obj.sha)) {
    throw new Error(
      `refs/tags/${tag} did not resolve to a commit SHA (got type="${obj?.type ?? ""}", sha="${obj?.sha ?? ""}")`,
    );
  }
  return obj.sha;
}

/** Ensures `refs/tags/<tag>` currently resolves to `expectedSha`. */
export async function verifyTagPointsToSha(
  client: GitHubClient,
  tag: string,
  expectedSha: string,
): Promise<void> {
  if (!SHA_RE.test(expectedSha)) {
    throw new Error(`expected commit SHA is invalid: "${expectedSha}"`);
  }
  const actual = await resolveTagCommitSha(client, tag);
  if (actual !== expectedSha) {
    throw new Error(`tag ${tag} now resolves to ${actual}, expected ${expectedSha}`);
  }
}

/**
 * Fetches the current Latest published release's tag name.
 * - HTTP 200: parses and strictly validates `tag_name`.
 * - HTTP 404 with GitHub's "Not Found" JSON payload: returns `null` (first release on the repo).
 * - Any other status, malformed body, or transport error: throws loudly.
 */
export async function fetchLatestReleaseTag(client: GitHubClient): Promise<string | null> {
  const path = `/repos/${client.repo}/releases/latest`;
  const res = await client.fetch(`${apiBaseOf(client)}${path}`, {
    method: "GET",
    headers: apiHeaders(client.token),
  });

  if (res.status === 404) {
    const body = (await parseJsonBody(res, `GET ${path} (404)`)) as { message?: unknown };
    if (typeof body?.message === "string" && /not found/i.test(body.message)) {
      return null;
    }
    throw new Error(
      `GET ${path} returned HTTP 404 without a confirmed GitHub Not Found message: ${JSON.stringify(body)}`,
    );
  }

  if (res.status !== 200) {
    const snippet = (await res.text().catch(() => "")).slice(0, 300);
    throw new Error(`GET ${path} failed with HTTP ${res.status}: ${snippet}`);
  }

  const body = (await parseJsonBody(res, `GET ${path} (200)`)) as { tag_name?: unknown };
  if (typeof body?.tag_name !== "string" || !body.tag_name) {
    throw new Error(`GET ${path} returned HTTP 200 without a valid tag_name`);
  }
  versionOf(body.tag_name);
  return body.tag_name;
}

/** Lists all releases (including drafts) matching `tag` across paginated results. */
export async function findExistingReleasesForTag(
  client: GitHubClient,
  tag: string,
): Promise<GitHubRelease[]> {
  const matched: GitHubRelease[] = [];
  for (let page = 1; page <= 100; page++) {
    const batch = await apiJson<GitHubRelease[]>(
      client,
      "GET",
      `/repos/${client.repo}/releases?per_page=100&page=${page}`,
    );
    if (!Array.isArray(batch)) {
      throw new Error(`GET /repos/${client.repo}/releases returned non-array payload`);
    }
    for (const rel of batch) {
      if (rel.tag_name === tag) matched.push(rel);
    }
    if (batch.length < 100) break;
  }
  return matched;
}

async function getReleaseById(client: GitHubClient, id: number): Promise<GitHubRelease> {
  return apiJson<GitHubRelease>(client, "GET", `/repos/${client.repo}/releases/${id}`);
}

async function deleteAssetById(client: GitHubClient, assetId: number): Promise<void> {
  const path = `/repos/${client.repo}/releases/assets/${assetId}`;
  const res = await client.fetch(`${apiBaseOf(client)}${path}`, {
    method: "DELETE",
    headers: apiHeaders(client.token),
  });
  if (!res.ok && res.status !== 204) {
    const snippet = (await res.text().catch(() => "")).slice(0, 300);
    throw new Error(`DELETE ${path} failed with HTTP ${res.status}: ${snippet}`);
  }
}

async function uploadAsset(
  client: GitHubClient,
  releaseId: number,
  name: string,
  bytes: Buffer,
): Promise<ReleaseAsset> {
  const url = `${uploadBaseOf(client)}/repos/${client.repo}/releases/${releaseId}/assets?name=${encodeURIComponent(name)}`;
  const res = await client.fetch(url, {
    method: "POST",
    headers: {
      ...apiHeaders(client.token),
      "Content-Type": "application/octet-stream",
      "Content-Length": String(bytes.length),
    },
    body: new Uint8Array(bytes),
  });
  if (!res.ok) {
    const snippet = (await res.text().catch(() => "")).slice(0, 300);
    throw new Error(
      `uploading asset ${name} to release ${releaseId} failed with HTTP ${res.status}: ${snippet}`,
    );
  }
  return (await parseJsonBody(res, `upload asset ${name}`)) as ReleaseAsset;
}

async function downloadAssetBytes(client: GitHubClient, assetId: number): Promise<Buffer> {
  const path = `/repos/${client.repo}/releases/assets/${assetId}`;
  const res = await client.fetch(`${apiBaseOf(client)}${path}`, {
    method: "GET",
    headers: apiHeaders(client.token, "application/octet-stream"),
    redirect: "manual",
  });
  if (res.status >= 300 && res.status < 400) {
    const location = res.headers.get("location");
    if (!location) {
      throw new Error(`GET ${path} returned HTTP ${res.status} without a Location header`);
    }
    // Follow the signed object-store URL without forwarding the GitHub Bearer token.
    const blobRes = await client.fetch(location, { method: "GET" });
    if (!blobRes.ok) {
      throw new Error(
        `downloading asset ${assetId} from redirect failed with HTTP ${blobRes.status}`,
      );
    }
    return Buffer.from(await blobRes.arrayBuffer());
  }
  if (!res.ok) {
    const snippet = (await res.text().catch(() => "")).slice(0, 300);
    throw new Error(`GET ${path} failed with HTTP ${res.status}: ${snippet}`);
  }
  return Buffer.from(await res.arrayBuffer());
}

const sha256Hex = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

export interface PublishOptions {
  client: GitHubClient;
  tag: string;
  expectedSha: string;
  assetsDir: string;
  notesFile: string;
  pubkey: string;
  marker?: string;
}

function verifyObservedDigest(
  name: string,
  observedDigest: string | null | undefined,
  expectedSha256: string,
  digestObserved: Set<string>,
): void {
  const expectedDigest = `sha256:${expectedSha256}`;
  if (observedDigest) {
    if (observedDigest !== expectedDigest) {
      throw new Error(
        `uploaded asset ${name} has digest ${observedDigest}, expected ${expectedDigest}`,
      );
    }
    digestObserved.add(name);
  } else if (digestObserved.has(name)) {
    throw new Error(
      `uploaded asset ${name} lost its previously verified digest (expected ${expectedDigest})`,
    );
  }
}

function assertDraftAssetsMatch(
  release: GitHubRelease,
  expectedFiles: readonly string[],
  localFiles: ReadonlyMap<string, { bytes: Buffer; sha256: string }>,
  uploadedAssets: ReadonlyMap<string, ReleaseAsset>,
  digestObserved: Set<string>,
): Map<string, ReleaseAsset> {
  if (release.assets.length !== expectedFiles.length) {
    throw new Error(
      `draft release ${release.id} has ${release.assets.length} assets, expected ${expectedFiles.length}`,
    );
  }
  const byName = new Map(release.assets.map((a) => [a.name, a]));
  if (byName.size !== expectedFiles.length) {
    throw new Error(`draft release ${release.id} has duplicate asset names`);
  }
  for (const name of expectedFiles) {
    const asset = byName.get(name);
    if (!asset) {
      throw new Error(`draft release ${release.id} is missing uploaded asset ${name}`);
    }
    const expectedAsset = uploadedAssets.get(name);
    if (!expectedAsset || asset.id !== expectedAsset.id) {
      throw new Error(
        `draft release ${release.id} asset ${name} has id ${asset.id}, expected ${expectedAsset?.id ?? "(none)"}`,
      );
    }
    if (asset.state !== "uploaded") {
      throw new Error(`uploaded asset ${name} has state "${asset.state}", expected "uploaded"`);
    }
    const local = localFiles.get(name)!;
    if (asset.size !== local.bytes.length) {
      throw new Error(
        `uploaded asset ${name} has size ${asset.size}, expected ${local.bytes.length}`,
      );
    }
    verifyObservedDigest(name, asset.digest, local.sha256, digestObserved);
  }
  return byName;
}

/**
 * Publishes a verified release for `tag` at `expectedSha`:
 * 1. Validates the local asset directory against `pubkey` and `SHA256SUMS.txt`.
 * 2. Verifies `refs/tags/<tag>` resolves to `expectedSha`.
 * 3. Creates a new workflow draft (with `target_commitish: expectedSha`) or resumes only a
 *    verified workflow-owned draft, giving it these notes and clearing any stale draft assets by ID.
 * 4. Re-verifies `refs/tags/<tag>` and draft state before every upload (never `--clobber`).
 * 5. Downloads every uploaded asset by ID, verifies sizes/digests/manifest/signatures.
 * 6. Computes `make_latest` strictly from `/releases/latest` (404 -> `"true"`, 200 -> semver
 *    comparison, error -> abort).
 * 7. Re-verifies `refs/tags/<tag>`, draft ownership/tag_name, and the exact uploaded asset list
 *    (IDs, names, sizes, digests, count) immediately before patching the release to `draft: false`.
 */
export async function publishRelease(
  options: PublishOptions,
): Promise<{ releaseId: number; makeLatest: "true" | "false" }> {
  const { client, tag, expectedSha, assetsDir, notesFile, pubkey } = options;
  const marker = options.marker ?? WORKFLOW_DRAFT_MARKER;

  // 1. Validate local files before touching GitHub.
  const expectedFiles = checkRelease(assetsDir, tag, pubkey);
  const localFiles = new Map<string, { bytes: Buffer; sha256: string }>();
  for (const name of expectedFiles) {
    const bytes = readFileSync(join(assetsDir, name));
    localFiles.set(name, { bytes, sha256: sha256Hex(bytes) });
  }

  // 2. Verify tag still points to the built commit.
  await verifyTagPointsToSha(client, tag, expectedSha);

  // 3. Find existing release or create a new draft targeting expectedSha.
  const existing = await findExistingReleasesForTag(client, tag);
  if (existing.length > 1) {
    throw new Error(`found ${existing.length} existing releases for ${tag}; refusing to publish`);
  }

  const body = `${plain(readFileSync(notesFile, "utf8")).trimEnd()}\n\n${marker}`;
  let release: GitHubRelease;
  if (existing.length === 1) {
    release = existing[0]!;
    assertOwnedWorkflowDraft(release, tag, expectedSha, marker);
  } else {
    release = await apiJson<GitHubRelease>(client, "POST", `/repos/${client.repo}/releases`, {
      tag_name: tag,
      target_commitish: expectedSha,
      name: `Tamma Flow Editor ${tag}`,
      body,
      draft: true,
      prerelease: false,
    });
    assertOwnedWorkflowDraft(release, tag, expectedSha, marker);
  }

  const releaseId = release.id;

  // 4. Give a resumed draft these notes and clear its stale assets, after re-verifying draft
  // ownership/state. Its page then says what `latest.json` says, which was made anew.
  release = await getReleaseById(client, releaseId);
  assertOwnedWorkflowDraft(release, tag, expectedSha, marker);
  if (!says(release, body)) {
    const path = `/repos/${client.repo}/releases/${releaseId}`;
    release = await apiJson<GitHubRelease>(client, "PATCH", path, { body });
    assertOwnedWorkflowDraft(release, tag, expectedSha, marker);
    if (!says(release, body)) {
      throw new Error(`release ${releaseId} (${tag}) did not take the notes`);
    }
  }
  for (const stale of release.assets) {
    release = await getReleaseById(client, releaseId);
    assertOwnedWorkflowDraft(release, tag, expectedSha, marker);
    await deleteAssetById(client, stale.id);
  }

  // 5. Re-verify tag right before uploading assets.
  await verifyTagPointsToSha(client, tag, expectedSha);

  // 6. Upload every verified file without --clobber, checking draft state and previously uploaded
  // assets (including any observed digests) before each upload, and validating each upload's
  // immediate response right away.
  const uploadedAssets = new Map<string, ReleaseAsset>();
  const digestObserved = new Set<string>();
  for (const name of [...RELEASE_FILES].sort()) {
    release = await getReleaseById(client, releaseId);
    assertOwnedWorkflowDraft(release, tag, expectedSha, marker);
    assertDraftAssetsMatch(
      release,
      [...uploadedAssets.keys()],
      localFiles,
      uploadedAssets,
      digestObserved,
    );
    const local = localFiles.get(name)!;
    const uploaded = await uploadAsset(client, releaseId, name, local.bytes);
    if (uploaded.name !== name) {
      throw new Error(`upload response returned asset name "${uploaded.name}", expected "${name}"`);
    }
    if (uploaded.state !== "uploaded") {
      throw new Error(`uploaded asset ${name} has state "${uploaded.state}", expected "uploaded"`);
    }
    if (uploaded.size !== local.bytes.length) {
      throw new Error(
        `uploaded asset ${name} has size ${uploaded.size}, expected ${local.bytes.length}`,
      );
    }
    verifyObservedDigest(name, uploaded.digest, local.sha256, digestObserved);
    uploadedAssets.set(name, uploaded);
  }

  // 7. Verify uploaded assets on the draft release match our manifest byte-for-byte.
  release = await getReleaseById(client, releaseId);
  assertOwnedWorkflowDraft(release, tag, expectedSha, marker);
  const uploadedByName = assertDraftAssetsMatch(
    release,
    expectedFiles,
    localFiles,
    uploadedAssets,
    digestObserved,
  );

  const downloadedDir = mkdtempSync(join(tmpdir(), "fe-verify-upload-"));
  try {
    for (const name of expectedFiles) {
      const uploaded = uploadedByName.get(name)!;
      const downloaded = await downloadAssetBytes(client, uploaded.id);
      const local = localFiles.get(name)!;
      if (sha256Hex(downloaded) !== local.sha256) {
        throw new Error(`downloaded asset ${name} does not match local SHA-256`);
      }
      writeFileSync(join(downloadedDir, name), downloaded);
    }
    checkRelease(downloadedDir, tag, pubkey);
  } finally {
    rmSync(downloadedDir, { recursive: true, force: true });
  }

  // 8. Determine Latest strictly from /releases/latest (404 = first release, errors fail loudly)
  // before the final pre-publish verification so a tag move or draft mutation during this lookup
  // still aborts publication.
  const currentLatest = await fetchLatestReleaseTag(client);
  const makeLatest: "true" | "false" =
    currentLatest === null || marksLatest(tag, currentLatest) ? "true" : "false";

  // 9. Re-verify tag SHA, draft ownership/tag_name, notes, and exact uploaded asset set
  // immediately before publishing.
  await verifyTagPointsToSha(client, tag, expectedSha);
  release = await getReleaseById(client, releaseId);
  assertOwnedWorkflowDraft(release, tag, expectedSha, marker);
  if (!says(release, body)) throw new Error(`the notes of release ${releaseId} (${tag}) changed`);
  assertDraftAssetsMatch(release, expectedFiles, localFiles, uploadedAssets, digestObserved);

  // 10. Publish by numeric release ID, with the notes of this run: whatever they were changed to
  // since the last look, these are what goes out.
  await apiJson<GitHubRelease>(client, "PATCH", `/repos/${client.repo}/releases/${releaseId}`, {
    draft: false,
    body,
    make_latest: makeLatest,
  });

  return { releaseId, makeLatest };
}

function pubkeyOf(file: string | undefined): string {
  if (file) return readFileSync(file, "utf8").trim();
  const conf = JSON.parse(readFileSync("apps/flow-editor/src-tauri/tauri.conf.json", "utf8"));
  return conf.plugins.updater.pubkey as string;
}

async function main(args: string[]): Promise<void> {
  if (args.length !== 4 && args.length !== 5) {
    console.error(
      "usage: release-publish.ts <assets-dir> <tag> <notes-file> <expected-sha> [<pubkey-file>]",
    );
    process.exit(2);
  }
  const [assetsDir, tag, notesFile, expectedSha, keyFile] = args as [
    string,
    string,
    string,
    string,
    string?,
  ];
  const token = process.env.GH_TOKEN;
  const repo = process.env.GITHUB_REPOSITORY;
  if (!token) throw new Error("GH_TOKEN is required");
  if (!repo) throw new Error("GITHUB_REPOSITORY is required");

  const result = await publishRelease({
    client: { repo, token, fetch: globalThis.fetch },
    tag,
    expectedSha,
    assetsDir,
    notesFile,
    pubkey: pubkeyOf(keyFile),
  });
  console.log(
    `published release ${result.releaseId} for ${tag} (make_latest=${result.makeLatest})`,
  );
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((e) => {
    console.error(`::error::${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  });
}
