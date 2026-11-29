
"use client";

import type { ContentType } from "@/types";
import {
  getWatchHistory,
  getLocalWatchlist,
} from "@/utils/localStorage";
import {
  getGorseInspiredRecommendations,
} from "@/utils/personalization/gorse-inspired-engine";
import type { RecommendationItem } from "@/utils/personalization/recommendation-engine";
import type { TasteProfile } from "@/utils/personalization/taste-engine";
import { getProfileStorageKey } from "@/utils/profiles";
import {
  getFeedbackVectors,
} from "@/utils/personalization/feedback-vector-engine";
import {
  buildNarrativeHomepageRows,
  clearNarrativeHomepageEngineCache,
} from "@/utils/personalization/narrative-homepage-engine";
import type {
  NarrativeHomepageRow,
} from "@/utils/personalization/narrative-homepage-engine";

/* =========================================================
   PUBLIC TYPES
   ========================================================= */

export type HomepageRow = NarrativeHomepageRow;

export type HomepageRecommendationSnapshot = {
  eligible: boolean;
  forYou: RecommendationItem[];
  rows: HomepageRow[];
};

type HomepageRecommendationListener = (
  snapshot: HomepageRecommendationSnapshot,
) => void;

type CacheEntry = {
  expiresAt: number;
  rows: HomepageRow[];
};

type SnapshotEntry = {
  expiresAt: number;
  snapshot: HomepageRecommendationSnapshot;
};

type PersistedSnapshot = SnapshotEntry & {
  key: string;
};

/* =========================================================
   CONFIGURATION
   ========================================================= */

const GENERATION_CACHE_TTL = 5 * 60 * 1000;
const SNAPSHOT_TTL = 5 * 60 * 1000;

const MAX_FOR_YOU_ITEMS = 12;

const DB_NAME = "ryuflix-homepage-recommendations";
const DB_VERSION = 1;
const DB_STORE = "snapshots";

/*
 * v6 ensures this engine cannot restore old narrative shelves.
 * The model revision also separates in-memory generations.
 */

const SNAPSHOT_BASE_KEY =
  "ryuflix_homepage_recommendations_v6";

const HOMEPAGE_MODEL_REVISION =
  "narrative-hybrid-v2";

/* =========================================================
   IN-MEMORY STATE
   ========================================================= */

const generationCache = new Map<string, CacheEntry>();

const generationInFlight = new Map<
  string,
  Promise<HomepageRow[]>
>();

const snapshotCache = new Map<string, SnapshotEntry>();

const snapshotInFlight = new Map<string, Promise<void>>();

const listeners = new Map<
  string,
  Set<HomepageRecommendationListener>
>();

let databasePromise: Promise<IDBDatabase | null> | null = null;

/* =========================================================
   PROFILE ACCESS
   ========================================================= */

function getTasteProfile(): TasteProfile | null {
  if (typeof window === "undefined") {
    return null;
  }

  try {
    const raw = window.localStorage.getItem(
      "ryuflix_taste_profile",
    );

    if (!raw) return null;

    const parsed: unknown = JSON.parse(raw);

    if (
      !parsed ||
      typeof parsed !== "object" ||
      Array.isArray(parsed)
    ) {
      return null;
    }

    const value = parsed as Record<string, unknown>;

    if (
      value.tasteProfile &&
      typeof value.tasteProfile === "object"
    ) {
      return value.tasteProfile as TasteProfile;
    }

    if (
      typeof value.confidence === "number" &&
      value.preferences
    ) {
      return value as unknown as TasteProfile;
    }

    return null;
  } catch {
    return null;
  }
}

function getFeedbackFingerprint(
  type: ContentType,
): string {
  try {
    return JSON.stringify(
      getFeedbackVectors(type).map((vector) => [
        vector.id,
        vector.mediaType,
        vector.positive,
        vector.negative,
        vector.confidence,
        vector.weight,
        vector.label,
        vector.timestamp,
        vector.explicitFeedback,
        vector.progress,
        vector.completed,
        vector.watchlisted,
      ]),
    );
  } catch {
    return "feedback-unavailable";
  }
}

function getProfileFingerprint(
  profile: TasteProfile | null,
): string {
  if (!profile) return "no-imported-profile";

  return JSON.stringify({
    confidence: profile.confidence,
    preferences: profile.preferences,
    summary: profile.summary,
    analyzed: profile.analyzed,
  });
}

/* =========================================================
   EXCLUSION HELPERS
   ========================================================= */

function getSuppressedIds(
  type: ContentType,
): Set<string> {
  const excluded = new Set<string>();

  try {
    for (const item of getWatchHistory()) {
      if (
        item?.type === type &&
        Number.isFinite(item.media_id)
      ) {
        excluded.add(`${type}:${item.media_id}`);
      }
    }
  } catch {
    // Watch history is optional.
  }

  try {
    for (const item of getLocalWatchlist()) {
      if (
        item?.type === type &&
        Number.isFinite(item.id)
      ) {
        excluded.add(`${type}:${item.id}`);
      }
    }
  } catch {
    // Watchlist is optional.
  }

  try {
    for (const vector of getFeedbackVectors(type)) {
      if (
        vector.explicitFeedback === "dislike" ||
        vector.explicitFeedback === "not_interested"
      ) {
        excluded.add(`${type}:${vector.id}`);
      }
    }
  } catch {
    // Explicit feedback is optional.
  }

  return excluded;
}

function filterVisibleRecommendations(
  recommendations: RecommendationItem[],
  type: ContentType,
): RecommendationItem[] {
  const excluded = getSuppressedIds(type);

  return recommendations
    .filter(
      (item) =>
        item.mediaType === type &&
        !excluded.has(`${item.mediaType}:${item.id}`),
    )
    .slice(0, MAX_FOR_YOU_ITEMS);
}

/* =========================================================
   GENERATION CACHE
   ========================================================= */

function makeGenerationKey(
  type: ContentType,
  profile: TasteProfile | null,
  recommendations: RecommendationItem[],
): string {
  return JSON.stringify({
    modelRevision: HOMEPAGE_MODEL_REVISION,
    type,
    profile: getProfileFingerprint(profile),
    feedback: getFeedbackFingerprint(type),
    recommendations: recommendations
      .slice(0, 36)
      .map((item) => `${item.mediaType}:${item.id}`),
  });
}

export async function generateHomepageRows(
  type: ContentType,
  suppliedRecommendations?: RecommendationItem[],
): Promise<HomepageRow[]> {
  const profile = getTasteProfile();

  const recommendations =
    suppliedRecommendations ??
    await getGorseInspiredRecommendations(
      type,
      30,
      profile,
    );

  const key = makeGenerationKey(
    type,
    profile,
    recommendations,
  );

  const cached = generationCache.get(key);

  if (cached && cached.expiresAt > Date.now()) {
    return cached.rows;
  }

  const existing = generationInFlight.get(key);

  if (existing) {
    return existing;
  }

  const job = buildNarrativeHomepageRows(
    type,
    recommendations,
  );

  generationInFlight.set(key, job);

  try {
    const rows = await job;

    generationCache.set(key, {
      expiresAt: Date.now() + GENERATION_CACHE_TTL,
      rows,
    });

    return rows;
  } finally {
    if (generationInFlight.get(key) === job) {
      generationInFlight.delete(key);
    }
  }
}

export function clearHomepageGenerationCache(): void {
  generationCache.clear();
  generationInFlight.clear();
  clearNarrativeHomepageEngineCache();
}

/* =========================================================
   PROFILE-SCOPED SNAPSHOT STORAGE
   ========================================================= */

function getSnapshotKey(type: ContentType): string {
  return `${getProfileStorageKey(SNAPSHOT_BASE_KEY)}:${type}`;
}

function isSnapshotEntry(
  value: unknown,
): value is SnapshotEntry {
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value)
  ) {
    return false;
  }

  const entry = value as Record<string, unknown>;
  const snapshot = entry.snapshot as
    | Record<string, unknown>
    | undefined;

  return (
    typeof entry.expiresAt === "number" &&
    !!snapshot &&
    typeof snapshot.eligible === "boolean" &&
    Array.isArray(snapshot.forYou) &&
    Array.isArray(snapshot.rows)
  );
}

function openDatabase(): Promise<IDBDatabase | null> {
  if (databasePromise) {
    return databasePromise;
  }

  databasePromise = new Promise((resolve) => {
    if (typeof indexedDB === "undefined") {
      resolve(null);
      return;
    }

    try {
      const request = indexedDB.open(
        DB_NAME,
        DB_VERSION,
      );

      request.onupgradeneeded = () => {
        const database = request.result;

        if (!database.objectStoreNames.contains(DB_STORE)) {
          database.createObjectStore(DB_STORE, {
            keyPath: "key",
          });
        }
      };

      request.onsuccess = () => {
        const database = request.result;

        database.onversionchange = () => {
          database.close();
          databasePromise = null;
        };

        resolve(database);
      };

      request.onerror = () => resolve(null);
      request.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });

  return databasePromise;
}

function readLocalSnapshot(
  key: string,
): SnapshotEntry | null {
  if (typeof window === "undefined") {
    return null;
  }

  try {
    const raw = window.localStorage.getItem(key);

    if (!raw) return null;

    const parsed: unknown = JSON.parse(raw);

    return isSnapshotEntry(parsed)
      ? parsed
      : null;
  } catch {
    return null;
  }
}

async function readDatabaseSnapshot(
  key: string,
): Promise<SnapshotEntry | null> {
  try {
    const database = await openDatabase();

    if (!database) return null;

    return await new Promise((resolve) => {
      const transaction = database.transaction(
        DB_STORE,
        "readonly",
      );

      const request = transaction
        .objectStore(DB_STORE)
        .get(key);

      request.onsuccess = () => {
        const result = request.result as
          | PersistedSnapshot
          | undefined;

        if (!result) {
          resolve(null);
          return;
        }

        const entry: SnapshotEntry = {
          expiresAt: result.expiresAt,
          snapshot: result.snapshot,
        };

        resolve(
          isSnapshotEntry(entry)
            ? entry
            : null,
        );
      };

      request.onerror = () => resolve(null);
      transaction.onerror = () => resolve(null);
    });
  } catch {
    return null;
  }
}

async function getSnapshot(
  type: ContentType,
): Promise<SnapshotEntry | null> {
  const key = getSnapshotKey(type);

  const memory = snapshotCache.get(key);

  if (memory) return memory;

  const local = readLocalSnapshot(key);

  if (local) {
    snapshotCache.set(key, local);
    return local;
  }

  const database = await readDatabaseSnapshot(key);

  if (database) {
    snapshotCache.set(key, database);

    try {
      window.localStorage.setItem(
        key,
        JSON.stringify(database),
      );
    } catch {
      // IndexedDB remains the durable fallback.
    }
  }

  return database;
}

async function persistSnapshot(
  key: string,
  entry: SnapshotEntry,
): Promise<void> {
  try {
    window.localStorage.setItem(
      key,
      JSON.stringify(entry),
    );
  } catch {
    // IndexedDB is the durable fallback.
  }

  try {
    const database = await openDatabase();

    if (!database) return;

    await new Promise<void>((resolve) => {
      const transaction = database.transaction(
        DB_STORE,
        "readwrite",
      );

      const record: PersistedSnapshot = {
        key,
        expiresAt: entry.expiresAt,
        snapshot: entry.snapshot,
      };

      transaction.objectStore(DB_STORE).put(record);

      transaction.oncomplete = () => resolve();
      transaction.onerror = () => resolve();
      transaction.onabort = () => resolve();
    });
  } catch {
    // Keep the in-memory and localStorage copies.
  }
}

async function publishSnapshot(
  type: ContentType,
  snapshot: HomepageRecommendationSnapshot,
): Promise<void> {
  const key = getSnapshotKey(type);

  const entry: SnapshotEntry = {
    expiresAt: Date.now() + SNAPSHOT_TTL,
    snapshot,
  };

  snapshotCache.set(key, entry);

  await persistSnapshot(key, entry);

  const subscribers = listeners.get(key);

  subscribers?.forEach((listener) => {
    try {
      listener(snapshot);
    } catch {
      // A subscriber must not interrupt other subscribers.
    }
  });
}

/* =========================================================
   SUBSCRIPTION API
   ========================================================= */

export function subscribeHomepageRecommendations(
  type: ContentType,
  listener: HomepageRecommendationListener,
): () => void {
  const key = getSnapshotKey(type);

  let subscribers = listeners.get(key);

  if (!subscribers) {
    subscribers = new Set();
    listeners.set(key, subscribers);
  }

  subscribers.add(listener);

  let active = true;

  const restore = async () => {
    const cached = await getSnapshot(type);

    if (!active) return;

    if (cached) {
      try {
        listener(cached.snapshot);
      } catch {
        // Ignore listener failures.
      }

      if (cached.expiresAt <= Date.now()) {
        void refreshHomepageRecommendations(type);
      }

      return;
    }

    void refreshHomepageRecommendations(type);
  };

  void restore();

  return () => {
    active = false;

    subscribers?.delete(listener);

    if (subscribers?.size === 0) {
      listeners.delete(key);
    }
  };
}

/* =========================================================
   FULL HOMEPAGE REFRESH
   ========================================================= */

export function refreshHomepageRecommendations(
  type: ContentType,
): Promise<void> {
  const key = getSnapshotKey(type);

  const existing = snapshotInFlight.get(key);

  if (existing) {
    return existing;
  }

  const job = (async () => {
    try {
      const profile = getTasteProfile();

      const recommendations =
        await getGorseInspiredRecommendations(
          type,
          30,
          profile,
        );

      const previous = await getSnapshot(type);

      /*
       * A temporary TMDB failure must not erase the last
       * successfully generated homepage.
       */

      if (
        recommendations.length === 0 &&
        previous &&
        (
          previous.snapshot.forYou.length > 0 ||
          previous.snapshot.rows.length > 0
        )
      ) {
        return;
      }

      const vectors = getFeedbackVectors(type);

      const rows = await generateHomepageRows(
        type,
        recommendations,
      );

      const forYou = filterVisibleRecommendations(
        recommendations,
        type,
      );

      const hasUserSignals =
        vectors.length > 0 ||
        Boolean(
          profile &&
          profile.confidence > 0,
        );

      const snapshot: HomepageRecommendationSnapshot = {
        eligible:
          hasUserSignals ||
          Boolean(previous?.snapshot.eligible),

        forYou:
          forYou.length > 0
            ? forYou
            : previous?.snapshot.forYou ?? [],

        rows,
      };

      await publishSnapshot(type, snapshot);
    } catch (error) {
      console.error(
        "[RyuFlixx] Homepage intelligence refresh failed:",
        error,
      );

      // Never erase the last successful snapshot on failure.
    }
  })();

  snapshotInFlight.set(key, job);

  void job.finally(() => {
    if (snapshotInFlight.get(key) === job) {
      snapshotInFlight.delete(key);
    }
  });

  return job;
}
