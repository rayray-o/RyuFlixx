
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

type GenerationCacheEntry = {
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

const GENERATION_CACHE_TTL = 30 * 60 * 1000;
const SNAPSHOT_TTL = 12 * 60 * 60 * 1000;

const MAX_FOR_YOU_ITEMS = 12;

const RECOMMENDATION_WAIT_LIMIT = 20_000;
const NARRATIVE_WAIT_LIMIT = 20_000;

const DB_NAME = "ryuflix-homepage-recommendations";
const DB_VERSION = 1;
const DB_STORE = "snapshots";

/*
 * v7 isolates snapshots made by the newer loading pipeline.
 * The previous v6 data remains untouched as a fallback.
 */

const SNAPSHOT_BASE_KEY =
  "ryuflix_homepage_recommendations_v7";

const HOMEPAGE_MODEL_REVISION =
  "narrative-hybrid-v3-fast-publish";

/* =========================================================
   IN-MEMORY STATE
   ========================================================= */

const generationCache = new Map<
  string,
  GenerationCacheEntry
>();

const generationInFlight = new Map<
  string,
  Promise<HomepageRow[]>
>();

const recommendationInFlight = new Map<
  string,
  Promise<RecommendationItem[]>
>();

const refreshInFlight = new Map<
  string,
  Promise<void>
>();

const lateRefreshInFlight = new Map<
  string,
  Promise<void>
>();

const lateRowPublication = new Map<
  string,
  Promise<void>
>();

const snapshotCache = new Map<string, SnapshotEntry>();

const listeners = new Map<
  string,
  Set<HomepageRecommendationListener>
>();

let databasePromise: Promise<IDBDatabase | null> | null = null;

/* =========================================================
   TIME-BOUNDED ASYNC HELPERS
   ========================================================= */

function withDeadline<T>(
  promise: Promise<T>,
  milliseconds: number,
): Promise<T | null> {
  return new Promise((resolve) => {
    let settled = false;

    const timeout = window.setTimeout(() => {
      if (settled) return;

      settled = true;
      resolve(null);
    }, milliseconds);

    promise.then(
      (value) => {
        if (settled) return;

        settled = true;
        window.clearTimeout(timeout);
        resolve(value);
      },
      () => {
        if (settled) return;

        settled = true;
        window.clearTimeout(timeout);
        resolve(null);
      },
    );
  });
}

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
   EXCLUSION AND FOR YOU HELPERS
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
   RECOMMENDATION REQUEST DEDUPLICATION
   ========================================================= */

function getRecommendationTaskKey(
  type: ContentType,
  profile: TasteProfile | null,
): string {
  return [
    type,
    getProfileFingerprint(profile),
    getFeedbackFingerprint(type),
  ].join("|");
}

function getRecommendationTask(
  type: ContentType,
  profile: TasteProfile | null,
): Promise<RecommendationItem[]> {
  const key = getRecommendationTaskKey(type, profile);

  const existing = recommendationInFlight.get(key);

  if (existing) return existing;

  const job = getGorseInspiredRecommendations(
    type,
    30,
    profile,
  ).catch((error) => {
    console.error(
      "[RyuFlixx] Gorse recommendation request failed:",
      error,
    );

    return [];
  });

  recommendationInFlight.set(key, job);

  void job.finally(() => {
    if (recommendationInFlight.get(key) === job) {
      recommendationInFlight.delete(key);
    }
  });

  return job;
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
    await getRecommendationTask(type, profile);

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

  if (existing) return existing;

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
  if (databasePromise) return databasePromise;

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
  if (typeof window === "undefined") return null;

  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return null;

    const parsed: unknown = JSON.parse(raw);

    return isSnapshotEntry(parsed) ? parsed : null;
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
          isSnapshotEntry(entry) ? entry : null,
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

  /*
   * Expired snapshots are still useful for immediate display.
   * Expiration schedules a refresh; it does not blank the page.
   */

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
    // Keep in-memory and localStorage copies.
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

  listeners.get(key)?.forEach((listener) => {
    try {
      listener(snapshot);
    } catch {
      // A subscriber must not interrupt other subscribers.
    }
  });
}

/* =========================================================
   LATE RESULT PUBLICATION
   ========================================================= */

async function publishCompletedNarrativeRows(
  type: ContentType,
  snapshot: HomepageRecommendationSnapshot,
  rowsPromise: Promise<HomepageRow[]>,
): Promise<void> {
  const key = getSnapshotKey(type);

  const existing = lateRowPublication.get(key);

  if (existing) return existing;

  const job = rowsPromise
    .then(async (rows) => {
      await publishSnapshot(type, {
        ...snapshot,
        rows,
      });
    })
    .catch((error) => {
      console.error(
        "[RyuFlixx] Late narrative row publication failed:",
        error,
      );
    });

  lateRowPublication.set(key, job);

  try {
    await job;
  } finally {
    if (lateRowPublication.get(key) === job) {
      lateRowPublication.delete(key);
    }
  }
}

/* =========================================================
   HOMEPAGE STAGED REFRESH
   ========================================================= */

async function completeHomepageRefresh(
  type: ContentType,
  profile: TasteProfile | null,
  recommendations: RecommendationItem[],
  previous: SnapshotEntry | null,
): Promise<void> {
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
  const forYou = filterVisibleRecommendations(
    recommendations,
    type,
  );

  const hasUserSignals =
    vectors.length > 0 ||
    Boolean(profile && profile.confidence > 0);

  /*
   * Stage 1: publish For You immediately.
   * Keep the previous generated shelves visible while the
   * narrative engine works on its new result.
   */

  const interimSnapshot: HomepageRecommendationSnapshot = {
    eligible:
      hasUserSignals ||
      Boolean(previous?.snapshot.eligible),

    forYou:
      forYou.length > 0
        ? forYou
        : previous?.snapshot.forYou ?? [],

    rows: previous?.snapshot.rows ?? [],
  };

  await publishSnapshot(type, interimSnapshot);

  /*
   * Stage 2: generate personalized shelves.
   * The UI waits at most 20 seconds for this stage.
   * The underlying task is allowed to finish and publish later.
   */

  const rowsPromise = generateHomepageRows(
    type,
    recommendations,
  );

  const rows = await withDeadline(
    rowsPromise,
    NARRATIVE_WAIT_LIMIT,
  );

  if (rows !== null) {
    await publishSnapshot(type, {
      ...interimSnapshot,
      rows,
    });

    return;
  }

  void publishCompletedNarrativeRows(
    type,
    interimSnapshot,
    rowsPromise,
  );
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

  const existing = refreshInFlight.get(key);

  if (existing) return existing;

  const lateExisting = lateRefreshInFlight.get(key);

  if (lateExisting) return lateExisting;

  const job = (async () => {
    try {
      const profile = getTasteProfile();
      const previous = await getSnapshot(type);

      const recommendationTask = getRecommendationTask(
        type,
        profile,
      );

      const recommendations = await withDeadline(
        recommendationTask,
        RECOMMENDATION_WAIT_LIMIT,
      );

      if (recommendations === null) {
        /*
         * Do not leave the homepage waiting for Gorse.
         * When its request eventually completes, finish the
         * refresh in the background and publish the result.
         */

        const lateJob = recommendationTask
          .then((resolved) =>
            completeHomepageRefresh(
              type,
              profile,
              resolved,
              previous,
            ),
          )
          .catch((error) => {
            console.error(
              "[RyuFlixx] Late recommendation refresh failed:",
              error,
            );
          });

        lateRefreshInFlight.set(key, lateJob);

        void lateJob.finally(() => {
          if (lateRefreshInFlight.get(key) === lateJob) {
            lateRefreshInFlight.delete(key);
          }
        });

        return;
      }

      await completeHomepageRefresh(
        type,
        profile,
        recommendations,
        previous,
      );
    } catch (error) {
      console.error(
        "[RyuFlixx] Homepage refresh failed:",
        error,
      );

      // Preserve the last successful homepage.
    }
  })();

  refreshInFlight.set(key, job);

  void job.finally(() => {
    if (refreshInFlight.get(key) === job) {
      refreshInFlight.delete(key);
    }
  });

  return job;
}
