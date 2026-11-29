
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
import {
  getSynopsisSimilarityScores,
  type SynopsisSeed,
} from "@/utils/personalization/synopsis-feature-engine";
import type { RecommendationItem } from "@/utils/personalization/recommendation-engine";

/* =========================================================
   PUBLIC CONTRACT
   ========================================================= */

export type NarrativeHomepageRow = {
  id: string;
  title: string;
  reason: string;
  items: RecommendationItem[];
  affinity: number;
  family: "theme" | "discovery";
};

type SparseVector = Map<string, number>;
type RawTermMap = Map<string, number>;

type Seed = {
  vector: FeedbackVector;
  weight: number;
};

type NarrativeDocument = {
  item: RecommendationItem;
  weight: number;
  timestamp: string;
  overview: string;
  keywords: string[];
  genres: string[];
  genreIds: number[];
  storyTerms: RawTermMap;
};

type Cluster = {
  id: string;
  documents: NarrativeDocument[];
  vector: SparseVector;
  genreMass: Map<number, number>;
  strength: number;
  cohesion: number;
};

type CandidateRecord = {
  item: RecommendationItem;
  sources: Set<number>;
};

type ScoredCandidate = {
  item: RecommendationItem;
  score: number;
  vector: SparseVector;
};

type CacheEntry<T> = {
  expiresAt: number;
  value: T;
};

type TitleSignal = {
  phrase: string;
  support: number;
  score: number;
  source: "synopsis" | "keyword";
};

/* =========================================================
   MODEL CONFIGURATION
   ========================================================= */

const TMDB_BASE_URL = "https://api.themoviedb.org/3";
const REQUEST_TIMEOUT = 4500;

const DETAIL_CACHE_TTL = 12 * 60 * 60 * 1000;
const KEYWORD_CACHE_TTL = 7 * 24 * 60 * 60 * 1000;
const RELATED_CACHE_TTL = 6 * 60 * 60 * 1000;

const MAX_POSITIVE_SEEDS = 12;
const MAX_NEGATIVE_SEEDS = 5;
const MAX_DETAIL_CACHE_ENTRIES = 360;

const MIN_CLUSTER_SIZE = 2;
const MIN_CLUSTER_SIMILARITY = 0.075;
const MAX_CLUSTERS = 8;
const MAX_ROWS = 6;

const MAX_ITEMS_PER_ROW = 16;
const MIN_ITEMS_PER_ROW = 4;

const DETAIL_CONCURRENCY = 9;
const DISCOVERY_CONCURRENCY = 8;
const MAX_KEYWORD_QUERIES = 8;
const MAX_RELATED_SEEDS = 4;
const MAX_CANDIDATES = 160;

/*
 * These remove prose filler and non-story metadata. They are not
 * a list of interests or row headings. No preferred genre, theme,
 * country or language is encoded as a user taste.
 */
const STOP_WORDS = new Set([
  "a", "about", "above", "after", "again", "against", "all",
  "also", "although", "always", "among", "an", "and", "another",
  "any", "are", "around", "as", "at", "away", "back", "be",
  "because", "been", "before", "being", "below", "between", "both",
  "but", "by", "can", "could", "did", "do", "does", "doing",
  "down", "during", "each", "either", "else", "even", "ever",
  "every", "few", "for", "from", "further", "get", "gets",
  "getting", "give", "given", "go", "goes", "going", "gone",
  "got", "had", "has", "have", "having", "he", "her", "here",
  "hers", "herself", "him", "himself", "his", "how", "however",
  "i", "if", "in", "into", "is", "it", "its", "itself", "just",
  "less", "many", "may", "me", "might", "more", "most", "much",
  "must", "my", "myself", "near", "never", "no", "nor", "not",
  "now", "of", "off", "on", "once", "one", "only", "or", "other",
  "others", "our", "ours", "ourselves", "out", "over", "own",
  "perhaps", "rather", "really", "same", "she", "should", "since",
  "so", "some", "someone", "something", "soon", "still", "such",
  "than", "that", "the", "their", "theirs", "them", "themselves",
  "then", "there", "these", "they", "this", "those", "through",
  "throughout", "to", "too", "toward", "under", "until", "up",
  "upon", "us", "very", "was", "we", "were", "what", "whatever",
  "when", "where", "whether", "which", "while", "who", "whom",
  "whose", "why", "will", "with", "within", "without", "would",
  "you", "your", "yours", "yourself", "yourselves", "one", "two",
  "three", "first", "second", "new", "young", "old", "man", "men",
  "woman", "women", "person", "people", "family", "life", "lives",
  "world", "year", "years", "day", "days", "time", "times", "way",
  "ways", "story", "stories", "film", "films", "movie", "movies",
  "series", "show", "character", "characters", "find", "finds",
  "found", "make", "makes", "made", "take", "takes", "taken",
  "place", "begins", "begin", "becomes", "become", "becoming",
  "tries", "try", "trying", "eventually", "embarks", "journey",
  "set", "sets", "group", "town", "city", "small", "large",
  "follows", "follow", "must", "continue", "continues", "return",
]);

const STRUCTURAL_METADATA = [
  /\bbased\s+on\b/i,
  /\bnovel\b/i,
  /\bbook\b/i,
  /\bcomic(?:\s+book)?\b/i,
  /\bmanga\b/i,
  /\bgraphic\s+novel\b/i,
  /\bvideo\s+game\b/i,
  /\bremake\b/i,
  /\bsequel\b/i,
  /\bprequel\b/i,
  /\badaptation\b/i,
  /\bfilmed\s+in\b/i,
  /\bset\s+in\b/i,
  /\bproduction\b/i,
  /\bscreenplay\b/i,
  /\bmovie\s+business\b/i,
  /\bfilm\s+industry\b/i,
  /\btelevision\s+industry\b/i,
  /\baward\s+winning\b/i,
];

const LOCATION_TERMS = new Set([
  "africa", "america", "asia", "europe", "oceania", "antarctica",
  "south korea", "north korea", "korea", "united states",
  "united kingdom", "hong kong", "new york", "los angeles",
  "san francisco", "tokyo", "seoul", "london", "paris", "rome",
  "india", "kuwait", "china", "japan", "france", "germany",
  "italy", "spain", "canada", "australia", "mexico", "brazil",
  "russia", "iran", "iraq", "turkey", "egypt", "thailand",
  "indonesia", "philippines", "vietnam", "taiwan", "singapore",
  "england", "scotland", "ireland", "wales", "sweden", "norway",
  "denmark", "finland", "poland", "ukraine", "pakistan", "nepal",
  "sri lanka", "bangladesh", "israel", "palestine", "saudi arabia",
  "united arab emirates", "uae", "afghanistan", "mongolia",
]);

const GENERIC_LABELS = new Set([
  "action film", "adventure film", "animated film", "comedy film",
  "crime film", "drama film", "fantasy film", "horror film",
  "romance film", "science fiction film", "thriller film",
  "fictional world", "fantasy world", "magical world", "film series",
  "based on true story", "male protagonist", "female protagonist",
  "superhero", "fictional character", "coming of age", "high school",
]);

/* =========================================================
   SMALL HELPERS
   ========================================================= */

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function normalize(value: string): string {
  return value
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .replace(/\s+/g, " ");
}

function mediaKey(item: Pick<RecommendationItem, "mediaType" | "id">): string {
  return `${item.mediaType}:${item.id}`;
}

function titleCase(value: string): string {
  return value
    .split(" ")
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ");
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }
  return value as Record<string, unknown>;
}

function asString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function asNumber(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function validTimestamp(value: string): number {
  const parsed = new Date(value).getTime();
  return Number.isFinite(parsed) ? parsed : 0;
}

async function mapConcurrent<T, R>(
  values: T[],
  concurrency: number,
  mapper: (value: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(values.length);
  let cursor = 0;
  const workerCount = Math.min(Math.max(1, concurrency), values.length);

  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (true) {
        const index = cursor++;
        if (index >= values.length) return;
        results[index] = await mapper(values[index], index);
      }
    }),
  );

  return results;
}

async function tmdb<T>(
  path: string,
  params: Record<string, string> = {},
): Promise<T | null> {
  if (typeof window === "undefined" || !env.NEXT_PUBLIC_TMDB_ACCESS_TOKEN) {
    return null;
  }

  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), REQUEST_TIMEOUT);

  try {
    const query = new URLSearchParams(params).toString();
    const response = await fetch(
      `${TMDB_BASE_URL}${path}${query ? `?${query}` : ""}`,
      {
        method: "GET",
        cache: "force-cache",
        signal: controller.signal,
        headers: {
          Authorization: `Bearer ${env.NEXT_PUBLIC_TMDB_ACCESS_TOKEN}`,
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

/* =========================================================
   METADATA QUALITY AND TEXT FEATURES
   ========================================================= */

function isBadLabelPhrase(value: string): boolean {
  const phrase = normalize(value);
  if (!phrase) return true;
  if (STRUCTURAL_METADATA.some((pattern) => pattern.test(phrase))) return true;
  if (GENERIC_LABELS.has(phrase)) return true;
  if (LOCATION_TERMS.has(phrase)) return true;

  const words = phrase.split(" ");
  if (words.some((word) => LOCATION_TERMS.has(word))) return true;
  if (words.some((word) => /^\d{2,4}$/.test(word))) return true;
  if (words.some((word) => STOP_WORDS.has(word))) return true;
  if (words.length < 2 || words.length > 4) return true;

  return false;
}

function tokenizeOverview(overview: string): string[] {
  return normalize(overview)
    .split(" ")
    .filter(Boolean);
}

/*
 * Phrase extraction keeps the original word positions. It never
 * removes a stop word and then joins words on either side of it.
 * This prevents "based on a novel" becoming the false phrase
 * "based novel".
 */
function extractSynopsisTerms(overview: string): RawTermMap {
  const words = tokenizeOverview(overview);
  const terms: RawTermMap = new Map();
  const isContentWord = (word: string) =>
    word.length >= 3 && !STOP_WORDS.has(word) && !/^\d+$/.test(word);
  const add = (key: string, value: number) => {
    terms.set(key, (terms.get(key) ?? 0) + value);
  };

  for (const word of words) {
    if (isContentWord(word)) add(`word:${word}`, 0.34);
  }

  for (let index = 0; index < words.length - 1; index++) {
    const first = words[index];
    const second = words[index + 1];
    if (!first || !second || !isContentWord(first) || !isContentWord(second)) continue;
    add(`phrase2:${first}_${second}`, 1.1);
  }

  for (let index = 0; index < words.length - 2; index++) {
    const first = words[index];
    const second = words[index + 1];
    const third = words[index + 2];
    if (
      !first || !second || !third ||
      !isContentWord(first) || !isContentWord(second) || !isContentWord(third)
    ) continue;
    add(`phrase3:${first}_${second}_${third}`, 1.4);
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
  const output: string[] = [];

  for (const entry of entries) {
    const name = asString(asRecord(entry)?.name).trim();
    const key = normalize(name);

    if (!key || key.length < 3 || seen.has(key) || isBadLabelPhrase(key)) continue;
    seen.add(key);
    output.push(name);
  }

  return output;
}

function buildDocumentTerms(
  overview: string,
  keywords: string[],
  genres: string[],
): RawTermMap {
  const terms = extractSynopsisTerms(overview);

  for (const keyword of keywords) {
    const key = normalize(keyword);
    if (!key || isBadLabelPhrase(key)) continue;
    terms.set(`tag:${key.replace(/ /g, "_")}`, 2.15);
  }

  /* Genres help cluster/rank but are deliberately weaker than story evidence. */
  for (const genre of genres) {
    const key = normalize(genre);
    if (!key) continue;
    terms.set(`genre:${key.replace(/ /g, "_")}`, 0.5);
  }

  return terms;
}

/* =========================================================
   FEEDBACK WEIGHTING
   ========================================================= */

function getSeedWeight(vector: FeedbackVector): number {
  const timestamp = validTimestamp(vector.timestamp);
  const ageDays = timestamp > 0
    ? Math.max(0, (Date.now() - timestamp) / 86_400_000)
    : 180;

  const recency = Math.pow(0.5, ageDays / 180);
  const explicitLike = vector.explicitFeedback === "like" ? 0.7 : 0;
  const watchlistOnly =
    vector.watchlisted &&
    vector.progress < 0.12 &&
    !vector.completed &&
    vector.explicitFeedback !== "like";

  return clamp(
    (
      vector.positive * 0.78 +
      vector.weight * 0.28 +
      explicitLike
    ) *
      (0.72 + recency * 0.28) *
      (watchlistOnly ? 0.5 : 1),
    0.1,
    3,
  );
}

function selectPositiveSeeds(vectors: FeedbackVector[]): Seed[] {
  return vectors
    .filter((vector) =>
      vector.confidence >= 0.12 &&
      vector.positive > vector.negative + 0.025 &&
      (vector.label >= 0.56 || vector.explicitFeedback === "like") &&
      vector.explicitFeedback !== "dislike" &&
      vector.explicitFeedback !== "not_interested",
    )
    .map((vector) => ({ vector, weight: getSeedWeight(vector) }))
    .sort((a, b) => b.weight - a.weight)
    .slice(0, MAX_POSITIVE_SEEDS);
}

function selectNegativeSeeds(vectors: FeedbackVector[]): Seed[] {
  return vectors
    .filter((vector) =>
      vector.confidence >= 0.2 &&
      (
        vector.explicitFeedback === "dislike" ||
        vector.explicitFeedback === "not_interested"
      ),
    )
    .map((vector) => ({
      vector,
      weight: clamp(vector.weight + vector.negative, 0.2, 3),
    }))
    .sort((a, b) => b.weight - a.weight)
    .slice(0, MAX_NEGATIVE_SEEDS);
}

/* =========================================================
   DETAILS CACHE AND ENRICHMENT
   ========================================================= */

const detailCache = new Map<string, CacheEntry<NarrativeDocument>>();
const detailInFlight = new Map<string, Promise<NarrativeDocument | null>>();
const keywordCache = new Map<string, CacheEntry<number | null>>();
const relatedCache = new Map<string, CacheEntry<RecommendationItem[]>>();

function pruneDetailCache(): void {
  const now = Date.now();
  for (const [key, entry] of detailCache) {
    if (entry.expiresAt <= now) detailCache.delete(key);
  }
  while (detailCache.size > MAX_DETAIL_CACHE_ENTRIES) {
    const oldest = detailCache.keys().next().value;
    if (!oldest) break;
    detailCache.delete(oldest);
  }
}

async function fetchNarrativeDetail(seed: Seed): Promise<NarrativeDocument | null> {
  const feedback = seed.vector;
  const key = `${feedback.mediaType}:${feedback.id}`;
  pruneDetailCache();

  const cached = detailCache.get(key);
  if (cached && cached.expiresAt > Date.now()) {
    return { ...cached.value, weight: seed.weight };
  }

  const existing = detailInFlight.get(key);
  if (existing) {
    const document = await existing;
    return document ? { ...document, weight: seed.weight } : null;
  }

  const request = (async () => {
    const raw = await tmdb<Record<string, unknown>>(
      `/${feedback.mediaType}/${feedback.id}`,
      {
        language: "en-US",
        append_to_response: "keywords",
      },
    );

    if (!raw) return null;

    const keywords = extractKeywords(raw.keywords);
    const genresRaw = Array.isArray(raw.genres) ? raw.genres : [];
    const genres = genresRaw
      .map((entry) => asString(asRecord(entry)?.name).trim())
      .filter(Boolean);
    const genreIds = genresRaw
      .map((entry) => asNumber(asRecord(entry)?.id))
      .filter((id) => id > 0);

    const overview = asString(raw.overview);

    const item: RecommendationItem = {
      id: feedback.id,
      mediaType: feedback.mediaType,
      title: asString(raw.title) || undefined,
      name: asString(raw.name) || undefined,
      overview: overview || undefined,
      poster_path: asString(raw.poster_path) || null,
      backdrop_path: asString(raw.backdrop_path) || null,
      vote_average: asNumber(raw.vote_average),
      vote_count: asNumber(raw.vote_count),
      popularity: asNumber(raw.popularity),
      release_date: asString(raw.release_date) || undefined,
      first_air_date: asString(raw.first_air_date) || undefined,
      original_language: asString(raw.original_language) || undefined,
      genre_ids: genreIds,
    };

    const document: NarrativeDocument = {
      item,
      weight: seed.weight,
      timestamp: feedback.timestamp,
      overview,
      keywords,
      genres,
      genreIds,
      storyTerms: buildDocumentTerms(overview, keywords, genres),
    };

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
    return document ? { ...document, weight: seed.weight } : null;
  } finally {
    if (detailInFlight.get(key) === request) {
      detailInFlight.delete(key);
    }
  }
}

/* =========================================================
   TF-IDF REPRESENTATION
   ========================================================= */

function buildIdf(documents: Array<{ storyTerms: RawTermMap }>): Map<string, number> {
  const frequencies = new Map<string, number>();
  for (const document of documents) {
    for (const term of document.storyTerms.keys()) {
      frequencies.set(term, (frequencies.get(term) ?? 0) + 1);
    }
  }

  const idf = new Map<string, number>();
  const total = Math.max(1, documents.length);
  for (const [term, count] of frequencies) {
    idf.set(term, 1 + Math.log((total + 1) / (count + 1)));
  }
  return idf;
}

function vectorize(terms: RawTermMap, idf: Map<string, number>): SparseVector {
  const vector: SparseVector = new Map();
  for (const [term, frequency] of terms) {
    const inverse = idf.get(term);
    if (inverse === undefined) continue;
    vector.set(term, (1 + Math.log(Math.max(1, frequency))) * inverse);
  }
  return vector;
}

function addWeightedVector(target: SparseVector, source: SparseVector, weight: number): void {
  for (const [term, value] of source) {
    target.set(term, (target.get(term) ?? 0) + value * weight);
  }
}

function cosine(left: SparseVector, right: SparseVector): number {
  if (left.size === 0 || right.size === 0) return 0;

  let dot = 0;
  let leftMagnitude = 0;
  let rightMagnitude = 0;

  for (const value of left.values()) leftMagnitude += value * value;
  for (const value of right.values()) rightMagnitude += value * value;
  for (const [term, value] of left) dot += value * (right.get(term) ?? 0);

  const denominator = Math.sqrt(leftMagnitude) * Math.sqrt(rightMagnitude);
  return denominator > 0 ? clamp(dot / denominator, 0, 1) : 0;
}

function buildDocumentVectors(
  documents: NarrativeDocument[],
  idf: Map<string, number>,
): Map<string, SparseVector> {
  return new Map(
    documents.map((document) => [
      mediaKey(document.item),
      vectorize(document.storyTerms, idf),
    ]),
  );
}

/* =========================================================
   LATENT INTEREST CLUSTERING
   ========================================================= */

function averageLinkSimilarity(
  left: NarrativeDocument[],
  right: NarrativeDocument[],
  vectors: Map<string, SparseVector>,
): number {
  let total = 0;
  let count = 0;

  for (const first of left) {
    const firstVector = vectors.get(mediaKey(first.item));
    if (!firstVector) continue;

    for (const second of right) {
      const secondVector = vectors.get(mediaKey(second.item));
      if (!secondVector) continue;
      total += cosine(firstVector, secondVector);
      count++;
    }
  }

  return count > 0 ? total / count : 0;
}

function stableClusterId(documents: NarrativeDocument[]): string {
  const value = documents
    .map((document) => mediaKey(document.item))
    .sort()
    .join("|");

  let hash = 2166136261;
  for (let index = 0; index < value.length; index++) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }

  return `interest-${(hash >>> 0).toString(36)}`;
}

function buildCluster(
  documents: NarrativeDocument[],
  vectors: Map<string, SparseVector>,
): Cluster {
  const centroid: SparseVector = new Map();
  const genreMass = new Map<number, number>();
  let totalWeight = 0;

  for (const document of documents) {
    const vector = vectors.get(mediaKey(document.item));
    if (vector) addWeightedVector(centroid, vector, document.weight);
    totalWeight += document.weight;

    for (const genreId of document.genreIds) {
      genreMass.set(
        genreId,
        (genreMass.get(genreId) ?? 0) + document.weight,
      );
    }
  }

  let cohesionTotal = 0;
  let pairs = 0;

  for (let i = 0; i < documents.length; i++) {
    const first = documents[i];
    if (!first) continue;
    const firstVector = vectors.get(mediaKey(first.item));
    if (!firstVector) continue;

    for (let j = i + 1; j < documents.length; j++) {
      const second = documents[j];
      if (!second) continue;
      const secondVector = vectors.get(mediaKey(second.item));
      if (!secondVector) continue;
      cohesionTotal += cosine(firstVector, secondVector);
      pairs++;
    }
  }

  const cohesion = pairs > 0 ? cohesionTotal / pairs : 0;
  const strength = clamp(
    (Math.log1p(totalWeight) / Math.log(20)) * 0.55 + cohesion * 0.45,
    0,
    1,
  );

  return {
    id: stableClusterId(documents),
    documents,
    vector: centroid,
    genreMass,
    strength,
    cohesion,
  };
}

function discoverClusters(documents: NarrativeDocument[]): Cluster[] {
  if (documents.length < MIN_CLUSTER_SIZE) return [];

  const idf = buildIdf(documents);
  const vectors = buildDocumentVectors(documents, idf);
  let groups: NarrativeDocument[][] = documents.map((document) => [document]);

  /* Average-link clustering preserves separate interests instead of forcing one profile centroid. */
  while (groups.length > 1) {
    let bestLeft = -1;
    let bestRight = -1;
    let bestSimilarity = 0;

    for (let left = 0; left < groups.length; left++) {
      for (let right = left + 1; right < groups.length; right++) {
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

    const merged = [...groups[bestLeft], ...groups[bestRight]];
    groups = groups.filter(
      (_group, index) => index !== bestLeft && index !== bestRight,
    );
    groups.push(merged);
  }

  return groups
    .filter((group) => group.length >= MIN_CLUSTER_SIZE)
    .map((group) => buildCluster(group, vectors))
    .sort((a, b) => b.strength - a.strength)
    .slice(0, MAX_CLUSTERS);
}

/* =========================================================
   DYNAMIC ROW TITLE SYNTHESIS
   ========================================================= */

function getTitleSignals(cluster: Cluster): TitleSignal[] {
  const signalMap = new Map<string, {
    phrase: string;
    documents: Set<string>;
    score: number;
    source: "synopsis" | "keyword";
  }>();

  for (const document of cluster.documents) {
    const docKey = mediaKey(document.item);
    const seen = new Set<string>();

    for (const keyword of document.keywords) {
      const phrase = normalize(keyword);
      if (isBadLabelPhrase(phrase) || seen.has(`tag:${phrase}`)) continue;
      seen.add(`tag:${phrase}`);

      const key = `tag:${phrase}`;
      const current = signalMap.get(key) ?? {
        phrase,
        documents: new Set<string>(),
        score: 0,
        source: "keyword" as const,
      };
      current.documents.add(docKey);
      current.score += document.weight * 1.15;
      signalMap.set(key, current);
    }

    for (const [term, frequency] of document.storyTerms) {
      if (!term.startsWith("phrase2:") && !term.startsWith("phrase3:")) continue;

      const phrase = term
        .replace(/^phrase2:/, "")
        .replace(/^phrase3:/, "")
        .replace(/_/g, " ");

      if (isBadLabelPhrase(phrase) || seen.has(`text:${phrase}`)) continue;
      seen.add(`text:${phrase}`);

      const key = `text:${phrase}`;
      const current = signalMap.get(key) ?? {
        phrase,
        documents: new Set<string>(),
        score: 0,
        source: "synopsis" as const,
      };
      current.documents.add(docKey);
      current.score += document.weight * Math.log1p(frequency) * 1.35;
      signalMap.set(key, current);
    }
  }

  const minimumSupport = Math.max(
    2,
    Math.ceil(cluster.documents.length * 0.45),
  );

  return [...signalMap.values()]
    .filter((signal) => signal.documents.size >= minimumSupport)
    .map((signal) => {
      const support = signal.documents.size;
      const supportRatio = support / cluster.documents.length;
      const sourceWeight = signal.source === "synopsis" ? 1.25 : 0.9;

      return {
        phrase: signal.phrase,
        support,
        source: signal.source,
        score: signal.score * supportRatio * sourceWeight,
      };
    })
    .sort((a, b) => b.score - a.score);
}

function generateShelfTitle(cluster: Cluster): string | null {
  const signals = getTitleSignals(cluster);
  if (signals.length === 0) return null;

  const chosen: TitleSignal[] = [];

  for (const signal of signals) {
    const words = new Set(signal.phrase.split(" "));
    const overlapsTooMuch = chosen.some((existing) => {
      const existingWords = existing.phrase.split(" ");
      const shared = existingWords.filter((word) => words.has(word)).length;
      return shared >= Math.min(existingWords.length, words.size) - 1;
    });

    if (!overlapsTooMuch) chosen.push(signal);
    if (chosen.length >= 2) break;
  }

  if (chosen.length === 0) return null;

  const label = chosen.map((signal) => titleCase(signal.phrase));
  return label.length === 1 ? label[0] : `${label[0]} & ${label[1]}`;
}

function buildClusterReason(cluster: Cluster): string {
  const titleSignals = getTitleSignals(cluster)
    .slice(0, 2)
    .map((signal) => titleCase(signal.phrase));

  const evidence = titleSignals.length > 0
    ? `Repeated signals include ${titleSignals.join(" and ")}.`
    : "The grouping comes from similarities across the story descriptions and metadata.";

  return `Discovered from ${cluster.documents.length} titles you positively engaged with. ${evidence}`;
}

function getClusterQueryKeywords(cluster: Cluster): string[] {
  const counts = new Map<string, { name: string; support: number; weight: number }>();

  for (const document of cluster.documents) {
    for (const keyword of document.keywords) {
      const key = normalize(keyword);
      if (!key || isBadLabelPhrase(key)) continue;

      const entry = counts.get(key) ?? {
        name: keyword,
        support: 0,
        weight: 0,
      };
      entry.support++;
      entry.weight += document.weight;
      counts.set(key, entry);
    }
  }

  return [...counts.values()]
    .filter((entry) => entry.support >= 2)
    .sort((a, b) => {
      const scoreA = a.weight * (1 + a.support / cluster.documents.length);
      const scoreB = b.weight * (1 + b.support / cluster.documents.length);
      return scoreB - scoreA;
    })
    .slice(0, 2)
    .map((entry) => entry.name);
}

/* =========================================================
   MULTI-SOURCE CANDIDATE RETRIEVAL
   ========================================================= */

async function resolveKeywordId(keyword: string): Promise<number | null> {
  const key = normalize(keyword);
  if (!key) return null;

  const cached = keywordCache.get(key);
  if (cached && cached.expiresAt > Date.now()) return cached.value;

  const response = await tmdb<{
    results?: Array<{ id?: number; name?: string }>;
  }>("/search/keyword", {
    query: keyword,
    page: "1",
  });

  const exact = (response?.results ?? []).find(
    (entry) =>
      typeof entry.id === "number" &&
      normalize(entry.name ?? "") === key,
  );

  const id = typeof exact?.id === "number" ? exact.id : null;
  keywordCache.set(key, {
    expiresAt: Date.now() + KEYWORD_CACHE_TTL,
    value: id,
  });
  return id;
}

function normalizeCandidate(
  raw: Record<string, unknown>,
  type: ContentType,
): RecommendationItem | null {
  const id = asNumber(raw.id);
  if (id <= 0) return null;

  return {
    id,
    mediaType: type,
    title: asString(raw.title) || undefined,
    name: asString(raw.name) || undefined,
    overview: asString(raw.overview) || undefined,
    poster_path: asString(raw.poster_path) || null,
    backdrop_path: asString(raw.backdrop_path) || null,
    vote_average: asNumber(raw.vote_average),
    vote_count: asNumber(raw.vote_count),
    popularity: asNumber(raw.popularity),
    release_date: asString(raw.release_date) || undefined,
    first_air_date: asString(raw.first_air_date) || undefined,
    original_language: asString(raw.original_language) || undefined,
    genre_ids: Array.isArray(raw.genre_ids)
      ? raw.genre_ids.filter(
          (value): value is number =>
            typeof value === "number" && Number.isFinite(value),
        )
      : [],
  };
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
    .map((raw) => normalizeCandidate(raw, type))
    .filter((item): item is RecommendationItem => item !== null);
}

async function fetchRelatedCandidates(
  item: RecommendationItem,
  clusterIndex: number,
  endpoint: "similar" | "recommendations",
): Promise<{ clusterIndex: number; items: RecommendationItem[] }> {
  const cacheKey = `${item.mediaType}:${item.id}:${endpoint}`;
  const cached = relatedCache.get(cacheKey);

  if (cached && cached.expiresAt > Date.now()) {
    return { clusterIndex, items: cached.value };
  }

  const response = await tmdb<{
    results?: Array<Record<string, unknown>>;
  }>(`/${item.mediaType}/${item.id}/${endpoint}`, {
    language: "en-US",
    page: "1",
  });

  const items = (response?.results ?? [])
    .map((raw) => normalizeCandidate(raw, item.mediaType))
    .filter((candidate): candidate is RecommendationItem => candidate !== null);

  relatedCache.set(cacheKey, {
    expiresAt: Date.now() + RELATED_CACHE_TTL,
    value: items,
  });

  return { clusterIndex, items };
}

function addCandidate(
  target: Map<string, CandidateRecord>,
  item: RecommendationItem,
  clusterIndex?: number,
): void {
  const key = mediaKey(item);
  const existing = target.get(key);

  if (!existing) {
    target.set(key, {
      item,
      sources: new Set(
        clusterIndex === undefined ? [] : [clusterIndex],
      ),
    });
    return;
  }

  existing.item = {
    ...existing.item,
    ...item,
    title: existing.item.title ?? item.title,
    name: existing.item.name ?? item.name,
    overview: existing.item.overview || item.overview,
    poster_path: existing.item.poster_path ?? item.poster_path,
    backdrop_path: existing.item.backdrop_path ?? item.backdrop_path,
  };

  if (clusterIndex !== undefined) existing.sources.add(clusterIndex);
}

async function retrieveCandidatePool(
  type: ContentType,
  clusters: Cluster[],
  recommendations: RecommendationItem[],
): Promise<Map<string, CandidateRecord>> {
  const candidates = new Map<string, CandidateRecord>();

  /* Keep Gorse's broader ranked list as one candidate source. */
  for (const item of recommendations.slice(12, 60)) {
    if (item.mediaType === type) addCandidate(candidates, item);
  }

  const keywordJobs: Array<{
    keyword: string;
    clusterIndex: number;
  }> = [];

  clusters.forEach((cluster, clusterIndex) => {
    for (const keyword of getClusterQueryKeywords(cluster)) {
      keywordJobs.push({ keyword, clusterIndex });
    }
  });

  const boundedKeywordJobs = keywordJobs.slice(0, MAX_KEYWORD_QUERIES);

  const relatedJobs: Array<{
    item: RecommendationItem;
    clusterIndex: number;
    endpoint: "similar" | "recommendations";
  }> = [];

  clusters.forEach((cluster, clusterIndex) => {
    const topSeeds = [...cluster.documents]
      .sort((a, b) => b.weight - a.weight)
      .slice(0, 1);

    for (const document of topSeeds) {
      relatedJobs.push({
        item: document.item,
        clusterIndex,
        endpoint: "similar",
      });
      relatedJobs.push({
        item: document.item,
        clusterIndex,
        endpoint: "recommendations",
      });
    }
  });

  const boundedRelatedJobs = relatedJobs.slice(0, MAX_RELATED_SEEDS * 2);

  const [keywordResults, relatedResults] = await Promise.all([
    mapConcurrent(
      boundedKeywordJobs,
      DISCOVERY_CONCURRENCY,
      async (job) => {
        const id = await resolveKeywordId(job.keyword);
        if (!id) {
          return {
            clusterIndex: job.clusterIndex,
            items: [] as RecommendationItem[],
          };
        }
        return {
          clusterIndex: job.clusterIndex,
          items: await fetchKeywordCandidates(type, id),
        };
      },
    ),
    mapConcurrent(
      boundedRelatedJobs,
      DISCOVERY_CONCURRENCY,
      (job) => fetchRelatedCandidates(
        job.item,
        job.clusterIndex,
        job.endpoint,
      ),
    ),
  ]);

  for (const result of [...keywordResults, ...relatedResults]) {
    for (const item of result.items) {
      addCandidate(candidates, item, result.clusterIndex);
    }
  }

  if (candidates.size <= MAX_CANDIDATES) return candidates;

  /* Bound memory and scoring work while retaining source diversity. */
  const ranked = [...candidates.entries()].sort((a, b) => {
    const sourceA = a[1].sources.size * 5;
    const sourceB = b[1].sources.size * 5;
    const qualityA = qualityScore(a[1].item);
    const qualityB = qualityScore(b[1].item);
    return sourceB + qualityB - sourceA - qualityA;
  });

  return new Map(ranked.slice(0, MAX_CANDIDATES));
}

/* =========================================================
   EXCLUSIONS AND QUALITY SIGNALS
   ========================================================= */

function getExcludedIds(
  type: ContentType,
  vectors: FeedbackVector[],
): Set<string> {
  const excluded = new Set<string>();

  try {
    for (const item of getWatchHistory()) {
      if (item?.type === type && Number.isFinite(item.media_id)) {
        excluded.add(`${type}:${item.media_id}`);
      }
    }
  } catch {
    // Local history is optional.
  }

  try {
    for (const item of getLocalWatchlist()) {
      if (item?.type === type && Number.isFinite(item.id)) {
        excluded.add(`${type}:${item.id}`);
      }
    }
  } catch {
    // Local watchlist is optional.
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

function qualityScore(item: RecommendationItem): number {
  const rating = clamp(item.vote_average ?? 0, 0, 10) / 10;
  const votes = Math.max(0, item.vote_count ?? 0);
  const confidence = votes / (votes + 70);
  const bayesianRating = rating * confidence + 0.58 * (1 - confidence);
  const popularity = clamp(
    Math.log1p(Math.max(0, item.popularity ?? 0)) / Math.log1p(1500),
    0,
    1,
  );
  return clamp(bayesianRating * 0.85 + popularity * 0.15, 0, 1);
}

function getGenreFit(cluster: Cluster, item: RecommendationItem): number {
  if (cluster.genreMass.size === 0 || !item.genre_ids?.length) return 0;

  let matched = 0;
  let total = 0;

  for (const weight of cluster.genreMass.values()) total += weight;
  for (const genreId of item.genre_ids) {
    matched += cluster.genreMass.get(genreId) ?? 0;
  }

  return total > 0 ? clamp(matched / total, 0, 1) : 0;
}

/* =========================================================
   HYBRID CANDIDATE RANKING
   ========================================================= */

function scoreCandidatesForCluster(
  cluster: Cluster,
  clusterIndex: number,
  candidates: CandidateRecord[],
  allPositive: NarrativeDocument[],
  negativeDocuments: NarrativeDocument[],
  recommendationRanks: Map<string, number>,
  excluded: Set<string>,
): ScoredCandidate[] {
  const scoringCorpus = [
    ...allPositive.map((document) => ({ storyTerms: document.storyTerms })),
    ...negativeDocuments.map((document) => ({ storyTerms: document.storyTerms })),
    ...candidates.map((candidate) => ({
      storyTerms: extractSynopsisTerms(candidate.item.overview ?? ""),
    })),
  ];

  const idf = buildIdf(scoringCorpus);
  const positiveProfile: SparseVector = new Map();
  const negativeProfile: SparseVector = new Map();

  for (const document of cluster.documents) {
    addWeightedVector(
      positiveProfile,
      vectorize(document.storyTerms, idf),
      document.weight,
    );
  }

  for (const document of negativeDocuments) {
    addWeightedVector(
      negativeProfile,
      vectorize(document.storyTerms, idf),
      document.weight,
    );
  }

  const positiveSeeds: SynopsisSeed[] = cluster.documents
    .filter((document) => Boolean(document.overview.trim()))
    .map((document) => ({ item: document.item, weight: document.weight }));

  const negativeSeeds: SynopsisSeed[] = negativeDocuments
    .filter((document) => Boolean(document.overview.trim()))
    .map((document) => ({ item: document.item, weight: document.weight }));

  const candidateItems = candidates.map((candidate) => candidate.item);
  const synopsisScores = getSynopsisSimilarityScores(
    candidateItems,
    positiveSeeds,
    negativeSeeds,
  );

  const scored: ScoredCandidate[] = [];

  for (const candidate of candidates) {
    const item = candidate.item;
    const key = mediaKey(item);
    if (excluded.has(key)) continue;

    const vector = vectorize(
      extractSynopsisTerms(item.overview ?? ""),
      idf,
    );

    const aggregateTextFit = cosine(vector, positiveProfile);
    const negativeTextFit = cosine(vector, negativeProfile);

    let strongestSeedFit = 0;
    for (const document of cluster.documents) {
      const seedVector = vectorize(document.storyTerms, idf);
      strongestSeedFit = Math.max(
        strongestSeedFit,
        cosine(vector, seedVector) * Math.min(1, document.weight),
      );
    }

    const textFit = aggregateTextFit * 0.68 + strongestSeedFit * 0.32;
    const rawSynopsisScore = synopsisScores.get(key) ?? 0;
    const synopsisFit = Math.max(0, rawSynopsisScore);
    const synopsisDislikeFit = Math.max(0, -rawSynopsisScore);
    const genreFit = getGenreFit(cluster, item);
    const sourceEvidence = candidate.sources.has(clusterIndex) ? 1 : 0;

    const rank = recommendationRanks.get(key);
    const recommendationPrior = rank === undefined
      ? 0
      : clamp(1 - rank / 50, 0, 1);

    const evidence =
      textFit * 0.42 +
      synopsisFit * 0.24 +
      genreFit * 0.09 +
      sourceEvidence * 0.12 +
      recommendationPrior * 0.055 +
      qualityScore(item) * 0.075;

    /* Retrieval is only a candidate source; actual story fit must qualify. */
    if (textFit < 0.025 && synopsisFit < 0.025) continue;
    if (evidence < 0.045) continue;

    const score =
      evidence -
      negativeTextFit * 0.1 -
      synopsisDislikeFit * 0.16;
    scored.push({ item, score, vector });
  }

  return scored.sort((a, b) => b.score - a.score);
}

/* =========================================================
   MAXIMUM-MARGINAL-RELEVANCE DIVERSITY
   ========================================================= */

function selectDiverseItems(
  ranked: ScoredCandidate[],
  globallyUsed: Set<string>,
): RecommendationItem[] {
  const remaining = ranked.filter(
    (entry) => !globallyUsed.has(mediaKey(entry.item)),
  );

  const selected: ScoredCandidate[] = [];
  const genreCounts = new Map<number, number>();

  while (
    remaining.length > 0 &&
    selected.length < MAX_ITEMS_PER_ROW
  ) {
    let bestIndex = -1;
    let bestAdjustedScore = -Infinity;

    for (let index = 0; index < remaining.length; index++) {
      const candidate = remaining[index];
      let redundancy = 0;

      for (const chosen of selected) {
        redundancy = Math.max(
          redundancy,
          cosine(candidate.vector, chosen.vector),
        );
      }

      let genrePenalty = 0;
      for (const genreId of candidate.item.genre_ids ?? []) {
        const count = genreCounts.get(genreId) ?? 0;
        if (count >= 4) genrePenalty += 0.045;
        else if (count >= 3) genrePenalty += 0.02;
      }

      /* MMR balances relevance against near-duplicate plots and genres. */
      const adjusted = candidate.score - redundancy * 0.13 - genrePenalty;

      if (adjusted > bestAdjustedScore) {
        bestAdjustedScore = adjusted;
        bestIndex = index;
      }
    }

    if (bestIndex < 0) break;

    const [chosen] = remaining.splice(bestIndex, 1);
    if (!chosen) break;

    selected.push(chosen);

    for (const genreId of chosen.item.genre_ids ?? []) {
      genreCounts.set(genreId, (genreCounts.get(genreId) ?? 0) + 1);
    }
  }

  return selected.map((entry) => entry.item);
}

/* =========================================================
   MAIN HOMEPAGE INTELLIGENCE PIPELINE
   ========================================================= */

export async function buildNarrativeHomepageRows(
  type: ContentType,
  recommendations: RecommendationItem[],
): Promise<NarrativeHomepageRow[]> {
  let feedback: FeedbackVector[];

  try {
    feedback = getFeedbackVectors(type);
  } catch {
    return [];
  }

  const positiveSeeds = selectPositiveSeeds(feedback);
  if (positiveSeeds.length < MIN_CLUSTER_SIZE) return [];

  const negativeSeeds = selectNegativeSeeds(feedback);

  const [positiveResults, negativeResults] = await Promise.all([
    mapConcurrent(positiveSeeds, DETAIL_CONCURRENCY, fetchNarrativeDetail),
    mapConcurrent(negativeSeeds, DETAIL_CONCURRENCY, fetchNarrativeDetail),
  ]);

  const positiveDocuments = positiveResults.filter(
    (document): document is NarrativeDocument => document !== null,
  );
  const negativeDocuments = negativeResults.filter(
    (document): document is NarrativeDocument => document !== null,
  );

  if (positiveDocuments.length < MIN_CLUSTER_SIZE) return [];

  const clusters = discoverClusters(positiveDocuments);
  if (clusters.length === 0) return [];

  const candidateMap = await retrieveCandidatePool(
    type,
    clusters,
    recommendations,
  );
  if (candidateMap.size === 0) return [];

  const candidates = [...candidateMap.values()].filter(
    (candidate) => candidate.item.mediaType === type,
  );

  const excluded = getExcludedIds(type, feedback);

  /* Keep For You independent from the generated narrative rows. */
  for (const item of recommendations.slice(0, 12)) {
    excluded.add(mediaKey(item));
  }

  const recommendationRanks = new Map<string, number>();
  recommendations.forEach((item, index) => {
    recommendationRanks.set(mediaKey(item), index);
  });

  const globallyUsed = new Set(excluded);
  const usedTitles = new Set<string>();
  const rows: NarrativeHomepageRow[] = [];

  for (let clusterIndex = 0; clusterIndex < clusters.length; clusterIndex++) {
    const cluster = clusters[clusterIndex];
    const title = generateShelfTitle(cluster);

    /* No fixed category headings and no weak metadata-only shelves. */
    if (!title) continue;

    const normalizedTitle = normalize(title);
    if (usedTitles.has(normalizedTitle)) continue;

    const ranked = scoreCandidatesForCluster(
      cluster,
      clusterIndex,
      candidates,
      positiveDocuments,
      negativeDocuments,
      recommendationRanks,
      excluded,
    );

    const items = selectDiverseItems(ranked, globallyUsed);
    if (items.length < MIN_ITEMS_PER_ROW) continue;

    usedTitles.add(normalizedTitle);
    for (const item of items) globallyUsed.add(mediaKey(item));

    rows.push({
      id: `${cluster.id}-${normalizedTitle.replace(/\s+/g, "-").slice(0, 48)}`,
      title,
      reason: buildClusterReason(cluster),
      items,
      affinity: cluster.strength,
      family: "theme",
    });

    if (rows.length >= MAX_ROWS) break;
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
  relatedCache.clear();
}
