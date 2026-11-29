
"use client";

import type { ContentType } from "@/types";
import { env } from "@/utils/env";
import {
  getWatchHistory,
  getLocalWatchlist,
} from "@/utils/localStorage";
import {
  getFeedbackVectors,
  type FeedbackVector,
} from "@/utils/personalization/feedback-vector-engine";
import type { RecommendationItem } from "@/utils/personalization/recommendation-engine";

/* =========================================================
   PUBLIC TYPES
   ========================================================= */

export type NarrativeHomepageRow = {
  id: string;
  title: string;
  reason: string;
  items: RecommendationItem[];
  affinity: number;
  family: "theme" | "discovery";
};

/* =========================================================
   CONFIGURATION
   ========================================================= */

const TMDB_BASE_URL = "https://api.themoviedb.org/3";
const REQUEST_TIMEOUT = 5500;

const DETAIL_CACHE_TTL = 12 * 60 * 60 * 1000;
const KEYWORD_CACHE_TTL = 7 * 24 * 60 * 60 * 1000;

const MAX_POSITIVE_SEEDS = 18;
const MAX_NEGATIVE_SEEDS = 7;
const MAX_DETAIL_CACHE_ENTRIES = 420;

const MIN_CLUSTER_SIZE = 2;
const MIN_CLUSTER_SIMILARITY = 0.075;
const MAX_CLUSTERS = 8;
const MAX_ROWS = 6;

const MAX_ITEMS_PER_ROW = 18;
const MIN_ITEMS_PER_ROW = 4;

const MAX_DISCOVERY_QUERIES = 12;
const MAX_QUERIES_PER_CLUSTER = 2;
const DETAIL_CONCURRENCY = 6;
const DISCOVERY_CONCURRENCY = 4;

const MAX_KEYWORDS_PER_DOCUMENT = 32;

/*
 * Ordinary language preprocessing only.
 * This removes common synopsis filler so the system can
 * discover recurring terms without predefined taste categories.
 */
const STOP_WORDS = new Set([
  "a", "about", "above", "after", "again", "against", "all",
  "also", "although", "always", "am", "an", "and", "any", "are",
  "around", "as", "at", "away", "back", "be", "because", "been",
  "before", "being", "below", "between", "both", "but", "by", "came",
  "can", "come", "comes", "could", "did", "do", "does", "doing",
  "down", "during", "each", "either", "else", "enough", "even",
  "ever", "every", "everyone", "everything", "few", "for", "from",
  "further", "get", "gets", "getting", "give", "given", "go", "goes",
  "going", "gone", "got", "had", "has", "have", "having", "he",
  "her", "here", "hers", "herself", "him", "himself", "his", "how",
  "however", "i", "if", "in", "into", "is", "it", "its", "itself",
  "just", "less", "many", "may", "me", "might", "more", "most",
  "much", "must", "my", "myself", "near", "never", "no", "nor",
  "not", "now", "of", "off", "on", "once", "one", "only", "or",
  "other", "others", "our", "ours", "ourselves", "out", "over",
  "own", "perhaps", "rather", "really", "same", "she", "should",
  "since", "so", "some", "someone", "something", "soon", "still",
  "such", "than", "that", "the", "their", "theirs", "them",
  "themselves", "then", "there", "these", "they", "this", "those",
  "through", "throughout", "to", "too", "toward", "under", "until",
  "up", "upon", "us", "very", "was", "we", "were", "what",
  "whatever", "when", "where", "whether", "which", "while", "who",
  "whom", "whose", "why", "will", "with", "within", "without",
  "would", "you", "your", "yours", "yourself", "yourselves",
  "someone", "something", "anyone", "anything", "everyone",
  "everything", "one", "two", "three", "first", "second",
  "new", "young", "old", "man", "men", "woman", "women",
  "person", "people", "family", "life", "lives", "world",
  "year", "years", "day", "days", "time", "times", "way", "ways",
  "story", "stories", "film", "movie", "series", "show", "character",
  "characters", "find", "finds", "found", "make", "makes", "made",
  "take", "takes", "taken", "place", "based", "follows", "follow",
  "begins", "begin", "begun", "becomes", "become", "becoming",
  "tries", "try", "trying", "decides", "decide", "eventually",
  "embarks", "journey", "set", "sets", "group", "town", "city",
  "small", "large",
]);

type RawTermMap = Map<string, number>;
type SparseVector = Map<string, number>;

type NarrativeDocument = {
  item: RecommendationItem;
  weight: number;
  timestamp: string;
  keywords: string[];
  rawTerms: RawTermMap;
};

type PositiveSeed = {
  vector: FeedbackVector;
  weight: number;
};

type NarrativeCluster = {
  id: string;
  documents: NarrativeDocument[];
  vector: SparseVector;
  strength: number;
  keywordCounts: Map<string, {
    name: string;
    count: number;
    weight: number;
  }>;
};

type CandidateRecord = {
  item: RecommendationItem;
  clusterSources: Set<string>;
};

type ScoredCandidate = {
  item: RecommendationItem;
  score: number;
};

type DiscoveryRequest = {
  keyword: string;
  clusterIds: string[];
};

type CacheEntry<T> = {
  expiresAt: number;
  value: T;
};

type KeywordTerm = {
  key: string;
  display: string;
  kind: "tag" | "trigram" | "bigram";
  score: number;
  documentFrequency: number;
};

/* =========================================================
   GENERAL HELPERS
   ========================================================= */

function clamp(
  value: number,
  minimum: number,
  maximum: number,
): number {
  return Math.min(maximum, Math.max(minimum, value));
}

function asRecord(
  value: unknown,
): Record<string, unknown> | null {
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value)
  ) {
    return null;
  }

  return value as Record<string, unknown>;
}

function asString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function asNumber(value: unknown): number {
  return typeof value === "number" &&
    Number.isFinite(value)
    ? value
    : 0;
}

function normalize(value: string): string {
  return value
    .toLowerCase()
    .trim()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .replace(/\s+/g, " ");
}

function slug(value: string): string {
  return normalize(value).replace(/\s+/g, "-").slice(0, 72);
}

function mediaKey(
  item: Pick<RecommendationItem, "mediaType" | "id">,
): string {
  return `${item.mediaType}:${item.id}`;
}

function titleOf(item: RecommendationItem): string {
  return item.title?.trim() ||
    item.name?.trim() ||
    `Title ${item.id}`;
}

function validTime(timestamp: string): number {
  const value = new Date(timestamp).getTime();
  return Number.isFinite(value) ? value : 0;
}

function timestampAgeDays(timestamp: string): number {
  const value = validTime(timestamp);
  if (!value) return 180;

  return Math.max(
    0,
    (Date.now() - value) / 86_400_000,
  );
}

function titleCase(value: string): string {
  return value
    .split(" ")
    .filter(Boolean)
    .map((word) => {
      if (/^[A-Z0-9]{2,5}$/.test(word)) return word;

      return word.charAt(0).toUpperCase() + word.slice(1);
    })
    .join(" ");
}

/* =========================================================
   TMDB REQUEST LAYER
   ========================================================= */

async function tmdb<T>(
  path: string,
  params: Record<string, string> = {},
): Promise<T | null> {
  if (
    typeof window === "undefined" ||
    !env.NEXT_PUBLIC_TMDB_ACCESS_TOKEN
  ) {
    return null;
  }

  const query = new URLSearchParams(params).toString();
  const controller = new AbortController();

  const timeout = window.setTimeout(
    () => controller.abort(),
    REQUEST_TIMEOUT,
  );

  try {
    const response = await fetch(
      `${TMDB_BASE_URL}${path}${query ? `?${query}` : ""}`,
      {
        method: "GET",
        cache: "force-cache",
        signal: controller.signal,
        headers: {
          Authorization:
            `Bearer ${env.NEXT_PUBLIC_TMDB_ACCESS_TOKEN}`,
          accept: "application/json",
        },
      },
    );

    if (!response.ok) return null;

    return await response.json() as T;
  } catch {
    return null;
  } finally {
    window.clearTimeout(timeout);
  }
}

async function mapWithConcurrency<T, R>(
  items: T[],
  concurrency: number,
  mapper: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let nextIndex = 0;

  const workerCount = Math.min(
    Math.max(1, concurrency),
    items.length,
  );

  const workers = Array.from(
    { length: workerCount },
    async () => {
      while (true) {
        const index = nextIndex++;

        if (index >= items.length) return;

        results[index] = await mapper(
          items[index],
          index,
        );
      }
    },
  );

  await Promise.all(workers);
  return results;
}

/* =========================================================
   UNSUPERVISED TEXT FEATURE EXTRACTION
   ========================================================= */

function addTerm(
  target: RawTermMap,
  key: string,
  amount: number,
): void {
  if (!key || key.length < 3) return;

  target.set(
    key,
    (target.get(key) ?? 0) + amount,
  );
}

function extractRawTerms(
  overview: string,
  keywords: string[],
): RawTermMap {
  const terms: RawTermMap = new Map();

  const normalizedOverview = normalize(overview);
  const words = normalizedOverview
    .split(" ")
    .filter(Boolean);

  const contentWords = words.filter(
    (word) =>
      word.length >= 3 &&
      !STOP_WORDS.has(word) &&
      !/^\d+$/.test(word),
  );

  for (const word of contentWords) {
    addTerm(terms, `word:${word}`, 0.42);
  }

  /* Adjacent phrases retain narrative context. */
  for (let index = 0; index < words.length - 1; index++) {
    const first = words[index];
    const second = words[index + 1];

    if (!first || !second) continue;

    if (
      first.length < 3 ||
      second.length < 3 ||
      STOP_WORDS.has(first) ||
      STOP_WORDS.has(second)
    ) {
      continue;
    }

    addTerm(
      terms,
      `bigram:${first}_${second}`,
      1.15,
    );
  }

  for (let index = 0; index < words.length - 2; index++) {
    const first = words[index];
    const second = words[index + 1];
    const third = words[index + 2];

    if (!first || !second || !third) continue;

    if (
      [first, second, third].some(
        (word) =>
          word.length < 3 ||
          STOP_WORDS.has(word),
      )
    ) {
      continue;
    }

    addTerm(
      terms,
      `trigram:${first}_${second}_${third}`,
      1.5,
    );
  }

  /* TMDB's own tags are high-value metadata, not hand-written themes. */
  for (const keyword of keywords) {
    const phrase = normalize(keyword);
    if (!phrase) continue;

    const parts = phrase.split(" ").filter(Boolean);

    if (
      parts.length === 0 ||
      parts.length > 5 ||
      parts.every((part) => STOP_WORDS.has(part))
    ) {
      continue;
    }

    addTerm(
      terms,
      `tag:${phrase.replace(/ /g, "_")}`,
      3.6,
    );

    if (parts.length === 2) {
      addTerm(
        terms,
        `bigram:${parts.join("_")}`,
        1.7,
      );
    } else if (parts.length === 3) {
      addTerm(
        terms,
        `trigram:${parts.join("_")}`,
        2.0,
      );
    }
  }

  return terms;
}

function extractKeywords(raw: unknown): string[] {
  const root = asRecord(raw);
  if (!root) return [];

  const entries = Array.isArray(root.keywords)
    ? root.keywords
    : Array.isArray(root.results)
      ? root.results
      : [];

  const seen = new Set<string>();
  const result: string[] = [];

  for (const entry of entries) {
    const name = asString(
      asRecord(entry)?.name,
    ).trim();

    const key = normalize(name);

    if (
      !key ||
      key.length < 3 ||
      seen.has(key) ||
      key.split(" ").every((part) => STOP_WORDS.has(part))
    ) {
      continue;
    }

    seen.add(key);
    result.push(name);

    if (result.length >= MAX_KEYWORDS_PER_DOCUMENT) {
      break;
    }
  }

  return result;
}

function buildDocument(
  item: RecommendationItem,
  keywords: string[],
  weight: number,
  timestamp: string,
): NarrativeDocument {
  return {
    item,
    weight,
    timestamp,
    keywords,
    rawTerms: extractRawTerms(
      item.overview ?? "",
      keywords,
    ),
  };
}

/* =========================================================
   FEEDBACK INTERPRETATION
   ========================================================= */

function positiveSeedWeight(
  vector: FeedbackVector,
): number {
  const ageDays = timestampAgeDays(vector.timestamp);

  const recency = Math.pow(
    0.5,
    ageDays / 180,
  );

  const explicitLike =
    vector.explicitFeedback === "like"
      ? 0.75
      : 0;

  const watchlistOnly =
    vector.watchlisted &&
    vector.progress < 0.12 &&
    !vector.completed &&
    vector.explicitFeedback !== "like";

  return clamp(
    (
      vector.positive * 0.9 +
      vector.weight * 0.32 +
      explicitLike
    ) *
      (0.72 + recency * 0.28) *
      (watchlistOnly ? 0.48 : 1),
    0.12,
    3,
  );
}

function selectPositiveSeeds(
  vectors: FeedbackVector[],
): PositiveSeed[] {
  return vectors
    .filter((vector) => {
      if (vector.confidence < 0.12) return false;

      if (vector.positive <= vector.negative + 0.025) {
        return false;
      }

      if (
        vector.explicitFeedback === "dislike" ||
        vector.explicitFeedback === "not_interested"
      ) {
        return false;
      }

      return (
        vector.label >= 0.56 ||
        vector.explicitFeedback === "like"
      );
    })
    .map((vector) => ({
      vector,
      weight: positiveSeedWeight(vector),
    }))
    .sort((a, b) => b.weight - a.weight)
    .slice(0, MAX_POSITIVE_SEEDS);
}

function selectNegativeSeeds(
  vectors: FeedbackVector[],
): PositiveSeed[] {
  return vectors
    .filter(
      (vector) =>
        vector.explicitFeedback === "dislike" &&
        vector.confidence >= 0.2,
    )
    .map((vector) => ({
      vector,
      weight: clamp(
        vector.weight + vector.negative,
        0.2,
        3,
      ),
    }))
    .sort((a, b) => b.weight - a.weight)
    .slice(0, MAX_NEGATIVE_SEEDS);
}

/* =========================================================
   DETAIL ENRICHMENT AND CACHING
   ========================================================= */

const detailCache = new Map<
  string,
  CacheEntry<NarrativeDocument>
>();

const detailInFlight = new Map<
  string,
  Promise<NarrativeDocument | null>
>();

function pruneDetailCache(): void {
  const now = Date.now();

  for (const [key, entry] of detailCache) {
    if (entry.expiresAt <= now) {
      detailCache.delete(key);
    }
  }

  while (detailCache.size > MAX_DETAIL_CACHE_ENTRIES) {
    const oldest = detailCache.keys().next().value;

    if (!oldest) break;

    detailCache.delete(oldest);
  }
}

async function fetchNarrativeDetail(
  seed: PositiveSeed,
): Promise<NarrativeDocument | null> {
  const vector = seed.vector;
  const key = `${vector.mediaType}:${vector.id}`;

  pruneDetailCache();

  const cached = detailCache.get(key);

  if (cached && cached.expiresAt > Date.now()) {
    return {
      ...cached.value,
      weight: seed.weight,
      timestamp: vector.timestamp,
    };
  }

  const existing = detailInFlight.get(key);

  if (existing) {
    const document = await existing;

    return document
      ? {
          ...document,
          weight: seed.weight,
          timestamp: vector.timestamp,
        }
      : null;
  }

  const request = (async () => {
    const raw = await tmdb<Record<string, unknown>>(
      `/${vector.mediaType}/${vector.id}`,
      {
        append_to_response: "keywords",
        language: "en-US",
      },
    );

    if (!raw) return null;

    const keywords = extractKeywords(raw.keywords);
    const overview = asString(raw.overview);

    const item: RecommendationItem = {
      id: vector.id,
      mediaType: vector.mediaType,

      title:
        asString(raw.title) || undefined,

      name:
        asString(raw.name) || undefined,

      overview: overview || undefined,

      poster_path:
        asString(raw.poster_path) || null,

      backdrop_path:
        asString(raw.backdrop_path) || null,

      vote_average: asNumber(raw.vote_average),
      vote_count: asNumber(raw.vote_count),
      popularity: asNumber(raw.popularity),

      release_date:
        asString(raw.release_date) || undefined,

      first_air_date:
        asString(raw.first_air_date) || undefined,

      original_language:
        asString(raw.original_language) || undefined,

      genre_ids: Array.isArray(raw.genres)
        ? raw.genres
            .map((entry) =>
              asNumber(asRecord(entry)?.id),
            )
            .filter((id) => id > 0)
        : [],
    };

    const document = buildDocument(
      item,
      keywords,
      seed.weight,
      vector.timestamp,
    );

    detailCache.set(key, {
      expiresAt: Date.now() + DETAIL_CACHE_TTL,
      value: document,
    });

    pruneDetailCache();

    return document;
  })();

  detailInFlight.set(key, request);

  try {
    const document = await request;

    return document
      ? {
          ...document,
          weight: seed.weight,
          timestamp: vector.timestamp,
        }
      : null;
  } finally {
    if (detailInFlight.get(key) === request) {
      detailInFlight.delete(key);
    }
  }
}

/* =========================================================
   TF-IDF VECTORIZATION
   ========================================================= */

function buildInverseDocumentFrequency(
  documents: Array<{ rawTerms: RawTermMap }>,
): Map<string, number> {
  const frequency = new Map<string, number>();
  const documentCount = documents.length;

  for (const document of documents) {
    for (const term of document.rawTerms.keys()) {
      frequency.set(
        term,
        (frequency.get(term) ?? 0) + 1,
      );
    }
  }

  const result = new Map<string, number>();

  for (const [term, count] of frequency) {
    result.set(
      term,
      1 + Math.log(
        (documentCount + 1) / (count + 1),
      ),
    );
  }

  return result;
}

function buildVector(
  rawTerms: RawTermMap,
  idf: Map<string, number>,
): SparseVector {
  const vector: SparseVector = new Map();

  for (const [term, frequency] of rawTerms) {
    const inverseFrequency = idf.get(term);
    if (inverseFrequency === undefined) continue;

    const termFrequency =
      1 + Math.log(Math.max(1, frequency));

    vector.set(
      term,
      termFrequency * inverseFrequency,
    );
  }

  return vector;
}

function addWeightedVector(
  target: SparseVector,
  source: SparseVector,
  weight: number,
): void {
  for (const [term, value] of source) {
    target.set(
      term,
      (target.get(term) ?? 0) + value * weight,
    );
  }
}

function cosineSimilarity(
  left: SparseVector,
  right: SparseVector,
): number {
  if (left.size === 0 || right.size === 0) {
    return 0;
  }

  let dot = 0;
  let leftMagnitude = 0;
  let rightMagnitude = 0;

  for (const value of left.values()) {
    leftMagnitude += value * value;
  }

  for (const value of right.values()) {
    rightMagnitude += value * value;
  }

  for (const [term, value] of left) {
    dot += value * (right.get(term) ?? 0);
  }

  const denominator =
    Math.sqrt(leftMagnitude) *
    Math.sqrt(rightMagnitude);

  return denominator > 0
    ? clamp(dot / denominator, 0, 1)
    : 0;
}

function makeDocumentVectors(
  documents: NarrativeDocument[],
  idf: Map<string, number>,
): Map<string, SparseVector> {
  return new Map(
    documents.map((document) => [
      mediaKey(document.item),
      buildVector(document.rawTerms, idf),
    ]),
  );
}

/* =========================================================
   AUTOMATIC INTEREST CLUSTER DISCOVERY
   ========================================================= */

function averageLinkSimilarity(
  left: NarrativeDocument[],
  right: NarrativeDocument[],
  vectors: Map<string, SparseVector>,
): number {
  let total = 0;
  let comparisons = 0;

  for (const first of left) {
    const firstVector = vectors.get(
      mediaKey(first.item),
    );

    if (!firstVector) continue;

    for (const second of right) {
      const secondVector = vectors.get(
        mediaKey(second.item),
      );

      if (!secondVector) continue;

      total += cosineSimilarity(
        firstVector,
        secondVector,
      );

      comparisons++;
    }
  }

  return comparisons > 0
    ? total / comparisons
    : 0;
}

function stableClusterId(
  documents: NarrativeDocument[],
): string {
  const source = documents
    .map((document) => mediaKey(document.item))
    .sort()
    .join("|");

  let hash = 2166136261;

  for (let index = 0; index < source.length; index++) {
    hash ^= source.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }

  return `discovered-${(hash >>> 0).toString(36)}`;
}

function buildCluster(
  documents: NarrativeDocument[],
  documentVectors: Map<string, SparseVector>,
): NarrativeCluster {
  const vector: SparseVector = new Map();

  const keywordCounts = new Map<string, {
    name: string;
    count: number;
    weight: number;
  }>();

  for (const document of documents) {
    const documentVector = documentVectors.get(
      mediaKey(document.item),
    );

    if (documentVector) {
      addWeightedVector(
        vector,
        documentVector,
        document.weight,
      );
    }

    for (const keyword of document.keywords) {
      const key = normalize(keyword);
      if (!key) continue;

      const existing = keywordCounts.get(key);

      if (existing) {
        existing.count += 1;
        existing.weight += document.weight;
      } else {
        keywordCounts.set(key, {
          name: keyword,
          count: 1,
          weight: document.weight,
        });
      }
    }
  }

  let cohesionTotal = 0;
  let cohesionPairs = 0;

  for (let left = 0; left < documents.length; left++) {
    const leftDocument = documents[left];
    if (!leftDocument) continue;

    const leftVector = documentVectors.get(
      mediaKey(leftDocument.item),
    );

    if (!leftVector) continue;

    for (
      let right = left + 1;
      right < documents.length;
      right++
    ) {
      const rightDocument = documents[right];
      if (!rightDocument) continue;

      const rightVector = documentVectors.get(
        mediaKey(rightDocument.item),
      );

      if (!rightVector) continue;

      cohesionTotal += cosineSimilarity(
        leftVector,
        rightVector,
      );

      cohesionPairs++;
    }
  }

  const cohesion = cohesionPairs > 0
    ? cohesionTotal / cohesionPairs
    : 0;

  const totalWeight = documents.reduce(
    (sum, document) => sum + document.weight,
    0,
  );

  return {
    id: stableClusterId(documents),
    documents,
    vector,
    strength:
      Math.log1p(totalWeight) *
      (0.45 + cohesion),
    keywordCounts,
  };
}

function discoverInterestClusters(
  documents: NarrativeDocument[],
): NarrativeCluster[] {
  if (documents.length < MIN_CLUSTER_SIZE) {
    return [];
  }

  const idf = buildInverseDocumentFrequency(documents);
  const vectors = makeDocumentVectors(documents, idf);

  let groups: NarrativeDocument[][] = documents.map(
    (document) => [document],
  );

  /*
   * Average-link agglomerative clustering discovers groups
   * from the viewing corpus. There are no named taste categories,
   * manually assigned concept IDs or fixed shelf headings.
   */

  while (groups.length > 1) {
    let bestLeft = -1;
    let bestRight = -1;
    let bestSimilarity = 0;

    for (let left = 0; left < groups.length; left++) {
      for (
        let right = left + 1;
        right < groups.length;
        right++
      ) {
        const similarity = averageLinkSimilarity(
          groups[left],
          groups[right],
          vectors,
        );

        if (similarity > bestSimilarity) {
          bestSimilarity = similarity;
          bestLeft = left;
          bestRight = right;
        }
      }
    }

    if (
      bestLeft < 0 ||
      bestRight < 0 ||
      bestSimilarity < MIN_CLUSTER_SIMILARITY
    ) {
      break;
    }

    const merged = [
      ...groups[bestLeft],
      ...groups[bestRight],
    ];

    groups = groups.filter(
      (_group, index) =>
        index !== bestLeft &&
        index !== bestRight,
    );

    groups.push(merged);
  }

  return groups
    .filter(
      (group) => group.length >= MIN_CLUSTER_SIZE,
    )
    .map((group) =>
      buildCluster(group, vectors),
    )
    .sort((a, b) => b.strength - a.strength)
    .slice(0, MAX_CLUSTERS);
}

/* =========================================================
   DYNAMIC SHELF-NAME GENERATION
   ========================================================= */

function getClusterLabelTerms(
  cluster: NarrativeCluster,
): KeywordTerm[] {
  const stats = new Map<string, {
    display: string;
    kind: KeywordTerm["kind"];
    score: number;
    docs: number;
  }>();

  for (const document of cluster.documents) {
    const seenInDocument = new Set<string>();

    for (const [term, frequency] of document.rawTerms) {
      let kind: KeywordTerm["kind"] | null = null;
      let display = "";

      if (term.startsWith("tag:")) {
        kind = "tag";
        display = term.slice(4).replace(/_/g, " ");
      } else if (term.startsWith("trigram:")) {
        kind = "trigram";
        display = term.slice(8).replace(/_/g, " ");
      } else if (term.startsWith("bigram:")) {
        kind = "bigram";
        display = term.slice(7).replace(/_/g, " ");
      }

      if (
        !kind ||
        !display ||
        seenInDocument.has(term)
      ) {
        continue;
      }

      seenInDocument.add(term);

      const existing = stats.get(term);
      const kindWeight =
        kind === "tag"
          ? 1.35
          : kind === "trigram"
            ? 1.15
            : 1;

      if (existing) {
        existing.score +=
          Math.log1p(frequency) *
          document.weight *
          kindWeight;

        existing.docs += 1;
      } else {
        stats.set(term, {
          display,
          kind,
          score:
            Math.log1p(frequency) *
            document.weight *
            kindWeight,
          docs: 1,
        });
      }
    }
  }

  const values = [...stats.entries()].map(
    ([key, value]) => ({
      key,
      display: value.display,
      kind: value.kind,
      score:
        value.score *
        (0.35 + value.docs / cluster.documents.length),
      documentFrequency: value.docs,
    }),
  );

  /* Shared descriptive phrases outrank phrases found in only one seed. */
  const shared = values.filter(
    (value) => value.documentFrequency >= 2,
  );

  const source = shared.length > 0
    ? shared
    : values.filter(
        (value) =>
          value.kind === "tag" ||
          value.kind === "trigram",
      );

  return source
    .sort((a, b) => {
      const kindPriority = (value: KeywordTerm) =>
        value.kind === "tag"
          ? 0.14
          : value.kind === "trigram"
            ? 0.08
            : 0;

      return (
        b.score + kindPriority(b) -
        (a.score + kindPriority(a))
      );
    })
    .filter(
      (value) =>
        value.display.split(" ").length >= 2,
    )
    .slice(0, 5);
}

function generateDynamicShelfTitle(
  cluster: NarrativeCluster,
): string {
  const phrases = getClusterLabelTerms(cluster)
    .map((entry) => entry.display)
    .filter(
      (phrase, index, all) =>
        all.findIndex(
          (candidate) =>
            normalize(candidate) === normalize(phrase),
        ) === index,
    )
    .slice(0, 3);

  if (phrases.length === 0) {
    const seedTitles = cluster.documents
      .slice()
      .sort((a, b) => b.weight - a.weight)
      .slice(0, 2)
      .map((document) => titleOf(document.item));

    return seedTitles.length > 1
      ? `${seedTitles[0]} & ${seedTitles[1]}`
      : seedTitles[0] ?? "Discovered From Your Viewing";
  }

  const display = phrases.map(titleCase);

  if (display.length === 1) return display[0];
  if (display.length === 2) {
    return `${display[0]} & ${display[1]}`;
  }

  return `${display[0]}, ${display[1]} & ${display[2]}`;
}

function buildClusterReason(
  cluster: NarrativeCluster,
): string {
  const titleTerms = getClusterLabelTerms(cluster)
    .slice(0, 3)
    .map((entry) => entry.display);

  const signalText = titleTerms.length > 0
    ? titleTerms.join(", ")
    : "recurring story and metadata patterns";

  return (
    `Discovered from ${cluster.documents.length} titles ` +
    `you engaged with. Shared signals: ${signalText}.`
  );
}

/* =========================================================
   KEYWORD-BASED CANDIDATE RETRIEVAL
   ========================================================= */

const keywordCache = new Map<
  string,
  CacheEntry<number | null>
>();

async function resolveKeywordId(
  keyword: string,
): Promise<number | null> {
  const key = normalize(keyword);
  if (!key) return null;

  const cached = keywordCache.get(key);

  if (cached && cached.expiresAt > Date.now()) {
    return cached.value;
  }

  const response = await tmdb<{
    results?: Array<{
      id?: number;
      name?: string;
    }>;
  }>("/search/keyword", {
    query: keyword,
    page: "1",
  });

  const exactMatch = (response?.results ?? []).find(
    (entry) =>
      typeof entry.id === "number" &&
      typeof entry.name === "string" &&
      normalize(entry.name) === key,
  );

  const id =
    typeof exactMatch?.id === "number"
      ? exactMatch.id
      : null;

  keywordCache.set(key, {
    expiresAt: Date.now() + KEYWORD_CACHE_TTL,
    value: id,
  });

  return id;
}

async function fetchKeywordCandidates(
  type: ContentType,
  keywordId: number,
): Promise<RecommendationItem[]> {
  const response = await tmdb<{
    results?: Array<Record<string, unknown>>;
  }>(`/discover/${type}`, {
    language: "en-US",
    include_adult: "false",
    sort_by: "vote_average.desc",
    "vote_count.gte": type === "movie" ? "35" : "18",
    with_keywords: String(keywordId),
    page: "1",
  });

  return (response?.results ?? [])
    .map((raw): RecommendationItem | null => {
      const id = asNumber(raw.id);
      if (id <= 0) return null;

      return {
        id,
        mediaType: type,

        title:
          asString(raw.title) || undefined,

        name:
          asString(raw.name) || undefined,

        overview:
          asString(raw.overview) || undefined,

        poster_path:
          asString(raw.poster_path) || null,

        backdrop_path:
          asString(raw.backdrop_path) || null,

        vote_average: asNumber(raw.vote_average),
        vote_count: asNumber(raw.vote_count),
        popularity: asNumber(raw.popularity),

        release_date:
          asString(raw.release_date) || undefined,

        first_air_date:
          asString(raw.first_air_date) || undefined,

        original_language:
          asString(raw.original_language) || undefined,

        genre_ids: Array.isArray(raw.genre_ids)
          ? raw.genre_ids.filter(
              (value): value is number =>
                typeof value === "number" &&
                Number.isFinite(value),
            )
          : [],
      };
    })
    .filter(
      (item): item is RecommendationItem =>
        item !== null,
    );
}

function addCandidate(
  candidates: Map<string, CandidateRecord>,
  item: RecommendationItem,
  clusterIds: string[] = [],
): void {
  const key = mediaKey(item);
  const existing = candidates.get(key);

  if (!existing) {
    candidates.set(key, {
      item,
      clusterSources: new Set(clusterIds),
    });

    return;
  }

  existing.item = {
    ...existing.item,
    ...item,

    title:
      existing.item.title ?? item.title,

    name:
      existing.item.name ?? item.name,

    overview:
      existing.item.overview || item.overview,

    poster_path:
      existing.item.poster_path ?? item.poster_path,

    backdrop_path:
      existing.item.backdrop_path ?? item.backdrop_path,
  };

  for (const clusterId of clusterIds) {
    existing.clusterSources.add(clusterId);
  }
}

function buildDiscoveryRequests(
  clusters: NarrativeCluster[],
): DiscoveryRequest[] {
  const requests = new Map<string, Set<string>>();

  for (const cluster of clusters) {
    const keywords = [...cluster.keywordCounts.values()]
      .sort((a, b) => {
        const scoreA =
          a.weight * (a.count >= 2 ? 1.25 : 1);

        const scoreB =
          b.weight * (b.count >= 2 ? 1.25 : 1);

        return scoreB - scoreA;
      })
      .slice(0, MAX_QUERIES_PER_CLUSTER);

    for (const entry of keywords) {
      const key = normalize(entry.name);
      if (!key) continue;

      const ids =
        requests.get(key) ?? new Set<string>();

      ids.add(cluster.id);
      requests.set(key, ids);
    }
  }

  return [...requests.entries()]
    .slice(0, MAX_DISCOVERY_QUERIES)
    .map(([keyword, clusterIds]) => ({
      keyword,
      clusterIds: [...clusterIds],
    }));
}

async function retrieveCandidatePool(
  type: ContentType,
  clusters: NarrativeCluster[],
  recommendations: RecommendationItem[],
): Promise<Map<string, CandidateRecord>> {
  const candidates = new Map<string, CandidateRecord>();

  /* The top For You shelf is kept separate from narrative shelves. */
  for (const item of recommendations.slice(12)) {
    if (item.mediaType === type) {
      addCandidate(candidates, item);
    }
  }

  const requests = buildDiscoveryRequests(clusters);

  const discovered = await mapWithConcurrency(
    requests,
    DISCOVERY_CONCURRENCY,
    async (request) => {
      const keywordId = await resolveKeywordId(
        request.keyword,
      );

      if (!keywordId) {
        return {
          clusterIds: request.clusterIds,
          items: [] as RecommendationItem[],
        };
      }

      const items = await fetchKeywordCandidates(
        type,
        keywordId,
      );

      return {
        clusterIds: request.clusterIds,
        items,
      };
    },
  );

  for (const result of discovered) {
    for (const item of result.items) {
      addCandidate(
        candidates,
        item,
        result.clusterIds,
      );
    }
  }

  return candidates;
}

/* =========================================================
   EXCLUSION AND CANDIDATE SCORING
   ========================================================= */

function getSuppressedIds(
  type: ContentType,
  vectors: FeedbackVector[],
): Set<string> {
  const excluded = new Set<string>();

  try {
    for (const entry of getWatchHistory()) {
      if (
        entry?.type === type &&
        Number.isFinite(entry.media_id)
      ) {
        excluded.add(`${type}:${entry.media_id}`);
      }
    }
  } catch {
    // Watch history is optional.
  }

  try {
    for (const entry of getLocalWatchlist()) {
      if (
        entry?.type === type &&
        Number.isFinite(entry.id)
      ) {
        excluded.add(`${type}:${entry.id}`);
      }
    }
  } catch {
    // Watchlist is optional.
  }

  for (const vector of vectors) {
    if (
      vector.mediaType === type &&
      (
        vector.explicitFeedback === "dislike" ||
        vector.explicitFeedback === "not_interested"
      )
    ) {
      excluded.add(`${type}:${vector.id}`);
    }
  }

  return excluded;
}

function qualityScore(
  item: RecommendationItem,
): number {
  const rating = clamp(
    item.vote_average ?? 0,
    0,
    10,
  ) / 10;

  const votes = Math.max(
    0,
    item.vote_count ?? 0,
  );

  const confidence = votes / (votes + 70);

  const adjustedRating =
    rating * confidence +
    0.58 * (1 - confidence);

  const popularity = Math.max(
    0,
    item.popularity ?? 0,
  );

  const popularitySignal = clamp(
    Math.log1p(popularity) / Math.log1p(1500),
    0,
    1,
  );

  return clamp(
    adjustedRating * 0.86 +
      popularitySignal * 0.14,
    0,
    1,
  );
}

function buildNegativeProfile(
  documents: NarrativeDocument[],
  idf: Map<string, number>,
): SparseVector {
  const profile: SparseVector = new Map();

  for (const document of documents) {
    addWeightedVector(
      profile,
      buildVector(document.rawTerms, idf),
      document.weight,
    );
  }

  return profile;
}

function scoreCandidatesForCluster(
  cluster: NarrativeCluster,
  candidates: CandidateRecord[],
  allDocuments: NarrativeDocument[],
  negativeDocuments: NarrativeDocument[],
  recommendationRanks: Map<string, number>,
  suppressed: Set<string>,
): ScoredCandidate[] {
  const candidateDocuments = candidates.map((candidate) => ({
    rawTerms: extractRawTerms(
      candidate.item.overview ?? "",
      [],
    ),
  }));

  const idf = buildInverseDocumentFrequency([
    ...allDocuments,
    ...negativeDocuments,
    ...candidateDocuments,
  ]);

  const negativeProfile = buildNegativeProfile(
    negativeDocuments,
    idf,
  );

  const positiveVectors = cluster.documents.map(
    (document) => ({
      vector: buildVector(document.rawTerms, idf),
      weight: document.weight,
    }),
  );

  const clusterProfile: SparseVector = new Map();

  for (const seed of positiveVectors) {
    addWeightedVector(
      clusterProfile,
      seed.vector,
      seed.weight,
    );
  }

  const ranked: ScoredCandidate[] = [];

  for (const candidate of candidates) {
    const item = candidate.item;
    const key = mediaKey(item);

    if (suppressed.has(key)) continue;

    const vector = buildVector(
      extractRawTerms(item.overview ?? "", []),
      idf,
    );

    const aggregateFit = cosineSimilarity(
      vector,
      clusterProfile,
    );

    let strongestFit = 0;

    for (const seed of positiveVectors) {
      strongestFit = Math.max(
        strongestFit,
        cosineSimilarity(vector, seed.vector) *
          Math.min(1, seed.weight),
      );
    }

    const narrativeFit =
      aggregateFit * 0.68 +
      strongestFit * 0.32;

    const sourceEvidence =
      candidate.clusterSources.has(cluster.id)
        ? 1
        : 0;

    const negativeFit = cosineSimilarity(
      vector,
      negativeProfile,
    );

    const rank = recommendationRanks.get(key);

    const recommendationSignal = rank === undefined
      ? 0
      : clamp(1 - rank / 36, 0, 1);

    /* A keyword match can enter the pool, but synopsis fit decides ranking. */
    if (
      narrativeFit < 0.035 &&
      sourceEvidence === 0
    ) {
      continue;
    }

    const score =
      narrativeFit * 0.76 +
      sourceEvidence * 0.13 +
      qualityScore(item) * 0.075 +
      recommendationSignal * 0.035 -
      negativeFit * 0.2;

    ranked.push({
      item,
      score,
    });
  }

  return ranked.sort(
    (a, b) => b.score - a.score,
  );
}

/* =========================================================
   ROW DIVERSITY
   ========================================================= */

function selectDiverseItems(
  ranked: ScoredCandidate[],
  used: Set<string>,
): RecommendationItem[] {
  const remaining = ranked.filter(
    ({ item }) => !used.has(mediaKey(item)),
  );

  const selected: RecommendationItem[] = [];
  const genreCounts = new Map<number, number>();

  while (
    remaining.length > 0 &&
    selected.length < MAX_ITEMS_PER_ROW
  ) {
    let bestIndex = -1;
    let bestScore = Number.NEGATIVE_INFINITY;

    for (
      let index = 0;
      index < remaining.length;
      index++
    ) {
      const candidate = remaining[index];
      let adjustedScore = candidate.score;

      for (const genreId of candidate.item.genre_ids ?? []) {
        const count = genreCounts.get(genreId) ?? 0;

        if (count >= 4) {
          adjustedScore -= 0.06;
        } else if (count >= 3) {
          adjustedScore -= 0.025;
        }
      }

      if (adjustedScore > bestScore) {
        bestScore = adjustedScore;
        bestIndex = index;
      }
    }

    if (bestIndex < 0) break;

    const [chosen] = remaining.splice(bestIndex, 1);
    if (!chosen) break;

    selected.push(chosen.item);

    for (const genreId of chosen.item.genre_ids ?? []) {
      genreCounts.set(
        genreId,
        (genreCounts.get(genreId) ?? 0) + 1,
      );
    }
  }

  return selected;
}

/* =========================================================
   MAIN HOMEPAGE INTELLIGENCE PIPELINE
   ========================================================= */

export async function buildNarrativeHomepageRows(
  type: ContentType,
  recommendations: RecommendationItem[],
): Promise<NarrativeHomepageRow[]> {
  let feedbackVectors: FeedbackVector[];

  try {
    feedbackVectors = getFeedbackVectors(type);
  } catch {
    return [];
  }

  const positiveSeeds = selectPositiveSeeds(
    feedbackVectors,
  );

  if (positiveSeeds.length < MIN_CLUSTER_SIZE) {
    return [];
  }

  const negativeSeeds = selectNegativeSeeds(
    feedbackVectors,
  );

  const [
    positiveResults,
    negativeResults,
  ] = await Promise.all([
    mapWithConcurrency(
      positiveSeeds,
      DETAIL_CONCURRENCY,
      fetchNarrativeDetail,
    ),
    mapWithConcurrency(
      negativeSeeds,
      DETAIL_CONCURRENCY,
      fetchNarrativeDetail,
    ),
  ]);

  const positiveDocuments = positiveResults.filter(
    (document): document is NarrativeDocument =>
      document !== null,
  );

  if (positiveDocuments.length < MIN_CLUSTER_SIZE) {
    return [];
  }

  const negativeDocuments = negativeResults.filter(
    (document): document is NarrativeDocument =>
      document !== null,
  );

  const clusters = discoverInterestClusters(
    positiveDocuments,
  );

  if (clusters.length === 0) {
    return [];
  }

  const candidateMap = await retrieveCandidatePool(
    type,
    clusters,
    recommendations,
  );

  if (candidateMap.size === 0) {
    return [];
  }

  const candidates = [...candidateMap.values()];

  const suppressed = getSuppressedIds(
    type,
    feedbackVectors,
  );

  /* Reserve For You titles so generated rows do not repeat that shelf. */
  for (const item of recommendations.slice(0, 12)) {
    suppressed.add(mediaKey(item));
  }

  const recommendationRanks = new Map<string, number>();

  recommendations.forEach((item, index) => {
    recommendationRanks.set(
      mediaKey(item),
      index,
    );
  });

  const used = new Set<string>(suppressed);
  const rows: NarrativeHomepageRow[] = [];
  const usedTitles = new Set<string>();

  for (const cluster of clusters) {
    const ranked = scoreCandidatesForCluster(
      cluster,
      candidates.filter(
        (candidate) => candidate.item.mediaType === type,
      ),
      positiveDocuments,
      negativeDocuments,
      recommendationRanks,
      used,
    );

    const selected = selectDiverseItems(
      ranked,
      used,
    );

    if (selected.length < MIN_ITEMS_PER_ROW) {
      continue;
    }

    const generatedTitle =
      generateDynamicShelfTitle(cluster);

    const normalizedTitle = normalize(generatedTitle);

    if (usedTitles.has(normalizedTitle)) {
      continue;
    }

    usedTitles.add(normalizedTitle);

    for (const item of selected) {
      used.add(mediaKey(item));
    }

    rows.push({
      id: `discovered-${slug(generatedTitle) || rows.length + 1}`,
      title: generatedTitle,
      reason: buildClusterReason(cluster),
      items: selected,
      affinity: cluster.strength,
      family: "theme",
    });

    if (rows.length >= MAX_ROWS) {
      break;
    }
  }

  return rows;
}

/* =========================================================
   CACHE RESET
   ========================================================= */

export function clearNarrativeHomepageEngineCache(): void {
  detailCache.clear();
  detailInFlight.clear();
  keywordCache.clear();
}
