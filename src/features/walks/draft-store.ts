import "server-only";

import { createHash, randomBytes } from "node:crypto";
import { deflateSync, inflateSync } from "node:zlib";
import { cookies } from "next/headers";
import { sqlite } from "@/db/client";
import { NEW_HIKE_DRAFT, type HikeDraft, type HikeResult } from "@/features/hikes/model";
import { swissDay } from "@/features/journey/model";
import { NEW_WALK_DRAFT, type WalkDraftSnapshot, type WalkResult } from "@/features/walks/model";

const COOKIE = "benchly_walk_draft";
const LIFETIME_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_RESULT_BYTES = 4 * 1024 * 1024;

type DraftState = Omit<WalkDraftSnapshot, "result" | "hike"> & { hike: Omit<HikeDraft, "result"> };
type OutingResults = { walk?: WalkResult; hike?: HikeResult };
type DraftRow = { state_json: string; result_blob: Buffer | null; expires_at: string };

function hash(token: string) {
  return createHash("sha256").update(token).digest("hex");
}

function expiry() {
  return new Date(Date.now() + LIFETIME_MS);
}

async function identity(create: boolean) {
  const store = await cookies();
  let token = store.get(COOKIE)?.value;
  if ((!token || !/^[A-Za-z0-9_-]{43}$/.test(token)) && create) token = randomBytes(32).toString("base64url");
  if (!token || !/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
  if (create) store.set(COOKIE, token, {
    httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "lax", path: "/", expires: expiry(),
  });
  return hash(token);
}

function prune() {
  sqlite.prepare("DELETE FROM walk_drafts WHERE expires_at <= ?").run(new Date().toISOString());
}

export async function loadStoredWalkDraft(): Promise<WalkDraftSnapshot | null> {
  const tokenHash = await identity(false);
  if (!tokenHash) return null;
  const row = sqlite.prepare("SELECT state_json,result_blob,expires_at FROM walk_drafts WHERE token_hash=? AND expires_at>?")
    .get(tokenHash, new Date().toISOString()) as DraftRow | undefined;
  if (!row) return null;
  try {
    const state = JSON.parse(row.state_json) as Partial<DraftState>;
    const { walk = null, hike = null } = readResults(row.result_blob);
    // A hike belongs to its day; afterwards only the entries remain.
    const today = swissDay(new Date().toISOString());
    const hikes = hike?.suggestions.some(({ forecast }) => forecast.date >= today) ? hike : null;
    return {
      ...NEW_WALK_DRAFT, ...state, result: walk, selected: chosenOrFirst(walk, state.selected),
      hike: { ...NEW_HIKE_DRAFT, ...state.hike, settings: { ...NEW_HIKE_DRAFT.settings, ...state.hike?.settings }, result: hikes, selected: chosenOrFirst(hikes, state.hike?.selected) },
    };
  } catch {
    // A corrupt or obsolete private draft is never allowed to break the map.
    return null;
  }
}

function chosenOrFirst(result: { suggestions: { id: string }[] } | null, selected = "") {
  return !result || result.suggestions.some(({ id }) => id === selected) ? selected : result.suggestions[0]?.id ?? "";
}

function readResults(blob: Buffer | null): OutingResults {
  if (!blob) return {};
  const stored = JSON.parse(inflateSync(blob, { maxOutputLength: 32 * 1024 * 1024 }).toString()) as OutingResults | WalkResult;
  // Drafts saved before hikes had results hold the walks alone.
  return "suggestions" in stored ? { walk: stored } : stored;
}

export async function storeWalkDraftState(state: DraftState) {
  const tokenHash = await identity(true);
  if (!tokenHash) throw new Error("Unable to create walk draft");
  prune();
  sqlite.prepare(`INSERT INTO walk_drafts(token_hash,state_json,updated_at,expires_at) VALUES(?,?,?,?)
    ON CONFLICT(token_hash) DO UPDATE SET state_json=excluded.state_json,updated_at=excluded.updated_at,expires_at=excluded.expires_at`)
    .run(tokenHash, JSON.stringify(state), new Date().toISOString(), expiry().toISOString());
}

/** Keeps the latest walks and the latest hikes side by side. New results answer the saved entries. */
export async function storeOutingResults(results: OutingResults) {
  const tokenHash = await identity(true);
  if (!tokenHash) throw new Error("Unable to create walk draft");
  prune();
  const existing = sqlite.prepare("SELECT state_json,result_blob FROM walk_drafts WHERE token_hash=?").get(tokenHash) as DraftRow | undefined;
  const blob = deflateSync(Buffer.from(JSON.stringify({ ...readResults(existing?.result_blob ?? null), ...results })), { level: 6 });
  if (blob.length > MAX_RESULT_BYTES) throw new Error("Walk result exceeds private draft limit");
  const state = JSON.parse(existing?.state_json ?? "{}") as Partial<DraftState>;
  if (results.walk) state.dirty = false;
  if (results.hike && state.hike) state.hike.dirty = false;
  sqlite.prepare(`INSERT INTO walk_drafts(token_hash,state_json,result_blob,updated_at,expires_at) VALUES(?,?,?,?,?)
    ON CONFLICT(token_hash) DO UPDATE SET state_json=excluded.state_json,result_blob=excluded.result_blob,updated_at=excluded.updated_at,expires_at=excluded.expires_at`)
    .run(tokenHash, JSON.stringify(state), blob, new Date().toISOString(), expiry().toISOString());
}

export async function removeStoredWalkDraft() {
  const store = await cookies();
  const tokenHash = await identity(false);
  if (tokenHash) sqlite.prepare("DELETE FROM walk_drafts WHERE token_hash=?").run(tokenHash);
  store.delete(COOKIE);
}
