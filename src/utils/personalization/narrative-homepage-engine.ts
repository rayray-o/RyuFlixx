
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

export type NarrativeHomepageRow = {
  id: string;
  title: string;
  reason: string;
  items: RecommendationItem[];
  affinity: number;
  family: "theme" | "discovery";
};

type Document = {
  item: RecommendationItem;
  vector: Map<string, number>;
  weight: number;
  keywords: string[];
};

type Cluster = {
  documents: Document[];
  vector: Map<string, number>;
  strength: number;
};

type Candidate = {
  item: RecommendationItem;
  sourceClusters: Set<number>;
};

type ScoredCandidate = {
  item: RecommendationItem;
  score: number;
};

const API = "https://api.themoviedb.org/3";
const TIMEOUT = 6000;

const MAX_SEEDS = 24;
const MAX_NEGATIVE_SEEDS = 10;
const MAX_CLUSTERS = 8;
const MAX_ROWS = 6;
const MAX_ITEMS_PER_ROW = 16;
const MIN_ITEMS_PER_ROW = 4;
const MIN_CLUSTER_SIZE = 2;

const DETAIL_CONCURRENCY = 5;
const DISCOVERY_CONCURRENCY = 4;

const detailCache = new Map<
  string,
  { expires: number; document: Document }
>();

const keywordCache = new Map<
  string,
  { expires: number; id: number | null }
>();

const STOP_WORDS = new Set([
  "about", "above", "after", "again", "against", "all",
  "also", "although", "always", "among", "an", "and",
  "another", "any", "are", "around", "as", "at", "away",
  "back", "be", "because", "been", "before", "being",
  "below", "between", "both", "but", "by", "can", "could",
  "did", "do", "does", "during", "each", "either", "else",
  "even", "ever", "every", "few", "for", "from", "further",
  "get", "gets", "getting", "give", "given", "go", "goes",
  "going", "had", "has", "have", "having", "he", "her",
  "here", "hers", "him", "himself", "his", "how", "however",
  "i", "if", "in", "into", "is", "it", "its", "itself",
  "just", "less", "many", "may", "me", "might", "more",
  "most", "much", "must", "my", "near", "never", "no",
  "nor", "not", "now", "of", "off", "on", "once", "one",
  "only", "or", "other", "others", "our", "out", "over",
  "own", "perhaps", "rather", "really", "same", "she",
  "should", "since", "so", "some", "someone", "something",
  "soon", "still", "such", "than", "that", "the", "their",
  "them", "then", "there", "these", "they", "this", "those",
  "through", "throughout", "to", "too", "toward", "under",
  "until", "up", "upon", "us", "very", "was", "we", "were",
  "what", "whatever", "when", "where", "whether", "which",
  "while", "who", "whom", "whose", "why", "will", "with",
  "within", "without", "would", "you", "your", "yours",
  "yourself", "young", "old", "man", "men", "woman",
  "women", "person", "people", "family", "life", "lives",
  "world", "year", "years", "day", "days", "time", "times",
  "way", "ways", "story", "stories", "film", "movie",
  "series", "show", "character", "characters", "find",
  "finds", "found", "make", "makes", "made", "take",
  "takes", "taken", "place", "begins", "begin", "becomes",
  "become", "becoming", "tries", "try", "trying", "eventually",
  "embarks", "journey", "set", "sets", "group", "town",
  "city", "small", "large", "new", "first", "second",
]);

/*
 * These are metadata-quality filters, not shelf names.
 * The engine is not allowed to turn production information
 * into a supposed narrative interest.
 */
const STRUCTURAL_METADATA = [
  /\bbased on\b/i,
  /\bnovel\b/i,
  /\bbook\b/i,
  /\bcomic book\b/i,
  /\bmanga\b/i,
  /\bvideo game\b/i,
  /\bremake\b/i,
  /\bsequel\b/i,
  /\bprequel\b/i,
  /\badaptation\b/i,
  /\bfilm industry\b/i,
  /\btelevision industry\b/i,
  /\bfilmed in\b/i,
  /\bset in\b/i,
  /\bproduction\b/i,
  /\bmovie business\b/i,
  /\baward winning\b/i,
];

const LOCATION_TERMS = new Set([
  "africa", "america", "asia", "europe", "oceania",
  "antarctica", "south korea", "north korea",
  "united states", "united kingdom", "hong kong",
  "new york", "los angeles", "san francisco",
  "tokyo", "seoul", "london", "paris", "rome",
  "india", "kuwait", "china", "japan", "france",
  "germany", "italy", "spain", "canada", "australia",
  "mexico", "brazil", "russia", "iran", "iraq",
  "turkey", "egypt", "thailand", "indonesia",
  "philippines", "vietnam", "taiwan", "singapore",
]);

function clamp(
  value: number,
  min: number,
  max: number,
): number {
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

function keyOf(item: RecommendationItem): string {
  return `${item.mediaType}:${item.id}`;
}

function titleOf(item: RecommendationItem): string {
  return item.title?.trim() ||
    item.name?.trim() ||
    `Title ${item.id}`;
}

function titleCase(value: string): string {
  return value
    .split(" ")
    .filter(Boolean)
    .map((word) =>
      word.length <= 3
        ? word.toUpperCase()
        : word[0].toUpperCase() + word.slice(1),
    )
    .join(" ");
}

function validRecord(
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

function stringValue(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function numberValue(value: unknown): number {
  return typeof value === "number" &&
    Number.isFinite(value)
    ? value
    : 0;
}

async function mapConcurrent<T, R>(
  values: T[],
  concurrency: number,
  mapper: (value: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(values.length);
  let next = 0;

  await Promise.all(
    Array.from(
      { length: Math.min(concurrency, values.length) },
      async () => {
        while (true) {
          const index = next++;
          if (index >= values.length) return;

          results[index] = await mapper(
            values[index],
            index,
          );
        }
      },
    ),
  );

  return results;
}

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

  const controller = new AbortController();

  const timer = window.setTimeout(
    () => controller.abort(),
    TIMEOUT,
  );

  try {
    const query = new URLSearchParams(params);

    const response = await fetch(
      `${API}${path}?${query.toString()}`,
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
    window.clearTimeout(timer);
  }
}

/* =========================================================
   TEXT UNDERSTANDING
   ========================================================= */

function tokenize(text: string): string[] {
  return normalize(text)
    .split(" ")
    .filter(
      (word) =>
        word.length >= 3 &&
        !STOP_WORDS.has(word) &&
        !/^\d+$/.test(word),
    );
}

function extractTextTerms(
  overview: string,
): Map<string, number> {
  const words = tokenize(overview);
  const terms = new Map<string, number>();

  const add = (term: string, weight: number) => {
    terms.set(term, (terms.get(term) ?? 0) + weight);
  };

  for (const word of words) {
    add(`w:${word}`, 0.35);
  }

  for (let i = 0; i < words.length - 1; i++) {
    const first = words[i];
    const second = words[i + 1];

    if (!first || !second) continue;

    add(`p:${first}_${second}`, 1.2);
  }

  for (let i = 0; i < words.length - 2; i++) {
    const first = words[i];
    const second = words[i + 1];
    const third = words[i + 2];

    if (!first || !second || !third) continue;

    add(`p:${first}_${second}_${third}`, 1.55);
  }

  return terms;
}

function isBadMetadataPhrase(phrase: string): boolean {
  const normalized = normalize(phrase);

  if (!normalized) return true;

  if (
    STRUCTURAL_METADATA.some((pattern) =>
      pattern.test(normalized),
    )
  ) {
    return true;
  }

  if (LOCATION_TERMS.has(normalized)) {
    return true;
  }

  const words = normalized.split(" ");

  if (
    words.some((word) =>
      LOCATION_TERMS.has(word),
    )
  ) {
    return true;
  }

  if (
    /\b(south|north|east|west)\s+(korea|africa|america|asia)\b/i
      .test(normalized)
  ) {
    return true;
  }

  return false;
}

function extractTmdbKeywords(raw: unknown): string[] {
  const root = validRecord(raw);
  if (!root) return [];

  const entries = Array.isArray(root.keywords)
    ? root.keywords
    : Array.isArray(root.results)
      ? root.results
      : [];

  const seen = new Set<string>();
  const result: string[] = [];

  for (const entry of entries) {
    const name = stringValue(
      validRecord(entry)?.name,
    ).trim();

    const key = normalize(name);

    if (
      !key ||
      key.length < 3 ||
      seen.has(key) ||
      isBadMetadataPhrase(key)
    ) {
      continue;
    }

    seen.add(key);
    result.push(name);
  }

  return result;
}

/* =========================================================
   FEEDBACK AND SEED SELECTION
   ========================================================= */

function seedWeight(vector: FeedbackVector): number {
  const age = Math.max(
    0,
    (Date.now() - new Date(vector.timestamp).getTime()) /
      86_400_000,
  );

  const recency = Number.isFinite(age)
    ? Math.pow(0.5, age / 180)
    : 0.35;

  const explicitLike =
    vector.explicitFeedback === "like" ? 0.8 : 0;

  const watchlistOnly =
    vector.watchlisted &&
    vector.progress < 0.12 &&
    !vector.completed &&
    vector.explicitFeedback !== "like";

  return clamp(
    (
      vector.positive * 0.9 +
      vector.weight * 0.3 +
      explicitLike
    ) *
      (0.7 + recency * 0.3) *
      (watchlistOnly ? 0.5 : 1),
    0.1,
    3,
  );
}

function getPositiveSeeds(
  vectors: FeedbackVector[],
): Array<{ vector: FeedbackVector; weight: number }> {
  return vectors
    .filter((vector) =>
      vector.confidence >= 0.12 &&
      vector.positive > vector.negative + 0.025 &&
      vector.label >= 0.56 &&
      vector.explicitFeedback !== "dislike" &&
      vector.explicitFeedback !== "not_interested",
    )
    .map((vector) => ({
      vector,
      weight: seedWeight(vector),
    }))
    .sort((a, b) => b.weight - a.weight)
    .slice(0, MAX_SEEDS);
}

function getNegativeSeeds(
  vectors: FeedbackVector[],
): Array<{ vector: FeedbackVector; weight: number }> {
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
    .slice(0, MAX_NEGATIVE_SEEDS);
}

/* =========================================================
   DETAIL ENRICHMENT
   ========================================================= */

async function fetchSeedDocument(
  seed: { vector: FeedbackVector; weight: number },
): Promise<Document | null> {
  const { vector, weight } = seed;
  const key = `${vector.mediaType}:${vector.id}`;

  const cached = detailCache.get(key);

  if (cached && cached.expires > Date.now()) {
    return {
      ...cached.document,
      weight,
    };
  }

  const raw = await tmdb<Record<string, unknown>>(
    `/${vector.mediaType}/${vector.id}`,
    {
      language: "en-US",
      append_to_response: "keywords",
    },
  );

  if (!raw) return null;

  const keywords = extractTmdbKeywords(raw.keywords);
  const overview = stringValue(raw.overview);

  const item: RecommendationItem = {
    id: vector.id,
    mediaType: vector.mediaType,
    title: stringValue(raw.title) || undefined,
    name: stringValue(raw.name) || undefined,
    overview: overview || undefined,
    poster_path: stringValue(raw.poster_path) || null,
    backdrop_path: stringValue(raw.backdrop_path) || null,
    vote_average: numberValue(raw.vote_average),
    vote_count: numberValue(raw.vote_count),
    popularity: numberValue(raw.popularity),
    release_date: stringValue(raw.release_date) || undefined,
    first_air_date: stringValue(raw.first_air_date) || undefined,
    original_language:
      stringValue(raw.original_language) || undefined,
    genre_ids: Array.isArray(raw.genres)
      ? raw.genres
          .map((genre) => numberValue(validRecord(genre)?.id))
          .filter((id) => id > 0)
      : [],
  };

  const document: Document = {
    item,
    vector: extractTextTerms(overview),
    weight,
    keywords,
  };

  detailCache.set(key, {
    expires: Date.now() + 12 * 60 * 60 * 1000,
    document,
  });

  return document;
}

/* =========================================================
   TF-IDF AND SIMILARITY
   ========================================================= */

function buildIdf(
  documents: Array<{ vector: Map<string, number> }>,
): Map<string, number> {
  const frequency = new Map<string, number>();

  for (const document of documents) {
    for (const term of document.vector.keys()) {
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
        (documents.length + 1) / (count + 1),
      ),
    );
  }

  return result;
}

function vectorize(
  source: Map<string, number>,
  idf: Map<string, number>,
): Map<string, number> {
  const result = new Map<string, number>();

  for (const [term, frequency] of source) {
    const inverse = idf.get(term);
    if (inverse === undefined) continue;

    result.set(
      term,
      (1 + Math.log(Math.max(1, frequency))) * inverse,
    );
  }

  return result;
}

function cosine(
  left: Map<string, number>,
  right: Map<string, number>,
): number {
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

function addVector(
  target: Map<string, number>,
  source: Map<string, number>,
  weight: number,
): void {
  for (const [term, value] of source) {
    target.set(
      term,
      (target.get(term) ?? 0) + value * weight,
    );
  }
}

/* =========================================================
   AUTOMATIC INTEREST DISCOVERY
   ========================================================= */

function clusterDocuments(
  documents: Document[],
): Cluster[] {
  if (documents.length < MIN_CLUSTER_SIZE) return [];

  const idf = buildIdf(documents);
  const vectors = new Map(
    documents.map((document) => [
      keyOf(document.item),
      vectorize(document.vector, idf),
    ]),
  );

  let groups = documents.map((document) => [document]);

  while (groups.length > 1) {
    let bestLeft = -1;
    let bestRight = -1;
    let bestSimilarity = 0;

    for (let i = 0; i < groups.length; i++) {
      for (let j = i + 1; j < groups.length; j++) {
        let total = 0;
        let count = 0;

        for (const a of groups[i]) {
          for (const b of groups[j]) {
            const av = vectors.get(keyOf(a.item));
            const bv = vectors.get(keyOf(b.item));

            if (!av || !bv) continue;

            total += cosine(av, bv);
            count++;
          }
        }

        const similarity = count > 0
          ? total / count
          : 0;

        if (similarity > bestSimilarity) {
          bestSimilarity = similarity;
          bestLeft = i;
          bestRight = j;
        }
      }
    }

    if (bestLeft < 0 || bestRight < 0 || bestSimilarity < 0.045) {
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
    .filter((group) => group.length >= MIN_CLUSTER_SIZE)
    .map((group) => {
      const centroid = new Map<string, number>();

      let mass = 0;

      for (const document of group) {
        const vector = vectors.get(keyOf(document.item));

        if (vector) {
          addVector(centroid, vector, document.weight);
        }

        mass += document.weight;
      }

      let cohesion = 0;
      let pairs = 0;

      for (let i = 0; i < group.length; i++) {
        for (let j = i + 1; j < group.length; j++) {
          const a = vectors.get(keyOf(group[i].item));
          const b = vectors.get(keyOf(group[j].item));

          if (!a || !b) continue;

          cohesion += cosine(a, b);
          pairs++;
        }
      }

      const averageCohesion = pairs > 0
        ? cohesion / pairs
        : 0;

      return {
        documents: group,
        vector: centroid,
        strength: Math.log1p(mass) * (0.4 + averageCohesion),
      };
    })
    .sort((a, b) => b.strength - a.strength)
    .slice(0, MAX_CLUSTERS);
}

/* =========================================================
   DYNAMIC SEMANTIC TITLE GENERATION
   ========================================================= */

function getSharedNarrativePhrases(
  cluster: Cluster,
): Array<{ phrase: string; score: number }> {
  const counts = new Map<string, {
    docs: Set<string>;
    score: number;
  }>();

  for (const document of cluster.documents) {
    const documentKey = keyOf(document.item);
    const seen = new Set<string>();

    for (const [term, frequency] of document.vector) {
      if (!term.startsWith("p:")) continue;

      const phrase = term.slice(2).replace(/_/g, " ");

      if (
        isBadMetadataPhrase(phrase) ||
        phrase.split(" ").length < 2 ||
        phrase.split(" ").length > 3
      ) {
        continue;
      }

      if (seen.has(phrase)) continue;
      seen.add(phrase);

      const entry = counts.get(phrase) ?? {
        docs: new Set<string>(),
        score: 0,
      };

      entry.docs.add(documentKey);
      entry.score +=
        Math.log1p(frequency) * document.weight;

      counts.set(phrase, entry);
    }
  }

  return [...counts.entries()]
    .filter(([, value]) =>
      value.docs.size >= 2,
    )
    .map(([phrase, value]) => ({
      phrase,
      score:
        value.score *
        (0.5 + value.docs.size / cluster.documents.length),
    }))
    .sort((a, b) => b.score - a.score);
}

function generateDynamicShelfTitle(
  cluster: Cluster,
): string | null {
  const phrases = getSharedNarrativePhrases(cluster);

  if (phrases.length === 0) return null;

  const selected: string[] = [];

  for (const candidate of phrases) {
    const words = candidate.phrase.split(" ");

    const overlaps = selected.some((existing) => {
      const existingWords = existing.split(" ");
      const shared = words.filter((word) =>
        existingWords.includes(word),
      ).length;

      return shared >= Math.min(words.length, existingWords.length) - 1;
    });

    if (!overlaps) {
      selected.push(candidate.phrase);
    }

    if (selected.length === 2) break;
  }

  if (selected.length === 0) return null;

  return selected.map(titleCase).join(" & ");
}

function buildReason(cluster: Cluster): string {
  const count = cluster.documents.length;

  return (
    `Discovered from recurring narrative patterns across ` +
    `${count} titles you engaged with.`
  );
}

/* =========================================================
   CANDIDATE RETRIEVAL
   ========================================================= */

async function resolveKeywordId(
  keyword: string,
): Promise<number | null> {
  const key = normalize(keyword);
  if (!key) return null;

  const cached = keywordCache.get(key);

  if (cached && cached.expires > Date.now()) {
    return cached.id;
  }

  const response = await tmdb<{
    results?: Array<{ id?: number; name?: string }>;
  }>("/search/keyword", {
    query: keyword,
    page: "1",
  });

  const match = (response?.results ?? []).find(
    (entry) =>
      typeof entry.id === "number" &&
      normalize(entry.name ?? "") === key,
  );

  const id = match?.id ?? null;

  keywordCache.set(key, {
    expires: Date.now() + 7 * 24 * 60 * 60 * 1000,
    id,
  });

  return id;
}

async function fetchCandidates(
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
      const id = numberValue(raw.id);
      if (!id) return null;

      return {
        id,
        mediaType: type,
        title: stringValue(raw.title) || undefined,
        name: stringValue(raw.name) || undefined,
        overview: stringValue(raw.overview) || undefined,
        poster_path: stringValue(raw.poster_path) || null,
        backdrop_path: stringValue(raw.backdrop_path) || null,
        vote_average: numberValue(raw.vote_average),
        vote_count: numberValue(raw.vote_count),
        popularity: numberValue(raw.popularity),
        release_date: stringValue(raw.release_date) || undefined,
        first_air_date: stringValue(raw.first_air_date) || undefined,
        original_language:
          stringValue(raw.original_language) || undefined,
        genre_ids: Array.isArray(raw.genre_ids)
          ? raw.genre_ids.filter(
              (id): id is number =>
                typeof id === "number" && Number.isFinite(id),
            )
          : [],
      };
    })
    .filter(
      (item): item is RecommendationItem =>
        item !== null,
    );
}

function getClusterKeywords(cluster: Cluster): string[] {
  const counts = new Map<string, number>();

  for (const document of cluster.documents) {
    for (const keyword of document.keywords) {
      const key = normalize(keyword);

      if (
        !key ||
        isBadMetadataPhrase(key) ||
        key.split(" ").length > 4
      ) {
        continue;
      }

      counts.set(key, (counts.get(key) ?? 0) + document.weight);
    }
  }

  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([keyword]) => keyword);
}

function addCandidate(
  target: Map<string, Candidate>,
  item: RecommendationItem,
  clusterIndex: number,
): void {
  const key = keyOf(item);
  const existing = target.get(key);

  if (existing) {
    existing.sourceClusters.add(clusterIndex);
    return;
  }

  target.set(key, {
    item,
    sourceClusters: new Set([clusterIndex]),
  });
}

async function retrieveCandidates(
  type: ContentType,
  clusters: Cluster[],
  recommendations: RecommendationItem[],
): Promise<Map<string, Candidate>> {
  const candidates = new Map<string, Candidate>();

  for (const item of recommendations.slice(12)) {
    if (item.mediaType !== type) continue;

    candidates.set(keyOf(item), {
      item,
      sourceClusters: new Set(),
    });
  }

  const requests = clusters.flatMap(
    (cluster, clusterIndex) =>
      getClusterKeywords(cluster)
        .map((keyword) => ({
          keyword,
          clusterIndex,
        })),
  );

  const discovered = await mapConcurrent(
    requests.slice(0, 16),
    DISCOVERY_CONCURRENCY,
    async (request) => {
      const id = await resolveKeywordId(request.keyword);

      if (!id) {
        return {
          clusterIndex: request.clusterIndex,
          items: [] as RecommendationItem[],
        };
      }

      return {
        clusterIndex: request.clusterIndex,
        items: await fetchCandidates(type, id),
      };
    },
  );

  for (const result of discovered) {
    for (const item of result.items) {
      addCandidate(
        candidates,
        item,
        result.clusterIndex,
      );
    }
  }

  return candidates;
}

/* =========================================================
   EXCLUSIONS AND RANKING
   ========================================================= */

function getExcludedIds(
  type: ContentType,
  vectors: FeedbackVector[],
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
    // Optional local data.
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
    // Optional local data.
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

function quality(item: RecommendationItem): number {
  const rating = clamp(item.vote_average ?? 0, 0, 10) / 10;
  const votes = Math.max(0, item.vote_count ?? 0);
  const confidence = votes / (votes + 70);

  const adjusted =
    rating * confidence + 0.58 * (1 - confidence);

  const popularity = clamp(
    Math.log1p(Math.max(0, item.popularity ?? 0)) /
      Math.log1p(1500),
    0,
    1,
  );

  return adjusted * 0.86 + popularity * 0.14;
}

function scoreClusterCandidates(
  cluster: Cluster,
  clusterIndex: number,
  candidates: Candidate[],
  allPositive: Document[],
  negative: Document[],
  excluded: Set<string>,
  used: Set<string>,
): ScoredCandidate[] {
  const corpus = [
    ...allPositive,
    ...negative,
    ...candidates.map((candidate) => ({
      vector: extractTextTerms(candidate.item.overview ?? ""),
    })),
  ];

  const idf = buildIdf(corpus);

  const positiveProfile = new Map<string, number>();

  for (const document of cluster.documents) {
    addVector(
      positiveProfile,
      vectorize(document.vector, idf),
      document.weight,
    );
  }

  const negativeProfile = new Map<string, number>();

  for (const document of negative) {
    addVector(
      negativeProfile,
      vectorize(document.vector, idf),
      document.weight,
    );
  }

  const seedVectors = cluster.documents.map((document) => ({
    vector: vectorize(document.vector, idf),
    weight: document.weight,
  }));

  const ranked: ScoredCandidate[] = [];

  for (const candidate of candidates) {
    const item = candidate.item;
    const key = keyOf(item);

    if (excluded.has(key) || used.has(key)) continue;

    const vector = vectorize(
      extractTextTerms(item.overview ?? ""),
      idf,
    );

    const aggregate = cosine(vector, positiveProfile);
    const negativeFit = cosine(vector, negativeProfile);

    let strongest = 0;

    for (const seed of seedVectors) {
      strongest = Math.max(
        strongest,
        cosine(vector, seed.vector) *
          Math.min(1, seed.weight),
      );
    }

    const narrativeFit =
      aggregate * 0.7 + strongest * 0.3;

    const discoveryEvidence =
      candidate.sourceClusters.has(clusterIndex) ? 1 : 0;

    if (
      narrativeFit < 0.025 &&
      discoveryEvidence === 0
    ) {
      continue;
    }

    const score =
      narrativeFit * 0.78 +
      discoveryEvidence * 0.1 +
      quality(item) * 0.12 -
      negativeFit * 0.24;

    ranked.push({ item, score });
  }

  return ranked.sort((a, b) => b.score - a.score);
}

function selectDiverse(
  ranked: ScoredCandidate[],
  used: Set<string>,
): RecommendationItem[] {
  const remaining = ranked.filter(
    (entry) => !used.has(keyOf(entry.item)),
  );

  const selected: RecommendationItem[] = [];
  const genreCounts = new Map<number, number>();

  while (
    remaining.length > 0 &&
    selected.length < MAX_ITEMS_PER_ROW
  ) {
    let bestIndex = -1;
    let bestScore = -Infinity;

    for (let index = 0; index < remaining.length; index++) {
      const entry = remaining[index];
      let adjusted = entry.score;

      for (const genre of entry.item.genre_ids ?? []) {
        const count = genreCounts.get(genre) ?? 0;

        if (count >= 4) adjusted -= 0.055;
        else if (count >= 3) adjusted -= 0.025;
      }

      if (adjusted > bestScore) {
        bestScore = adjusted;
        bestIndex = index;
      }
    }

    if (bestIndex < 0) break;

    const [chosen] = remaining.splice(bestIndex, 1);
    if (!chosen) break;

    selected.push(chosen.item);

    for (const genre of chosen.item.genre_ids ?? []) {
      genreCounts.set(
        genre,
        (genreCounts.get(genre) ?? 0) + 1,
      );
    }
  }

  return selected;
}

/* =========================================================
   MAIN PIPELINE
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

  const positiveSeeds = getPositiveSeeds(feedback);

  if (positiveSeeds.length < MIN_CLUSTER_SIZE) {
    return [];
  }

  const negativeSeeds = getNegativeSeeds(feedback);

  const [positiveResults, negativeResults] = await Promise.all([
    mapConcurrent(
      positiveSeeds,
      DETAIL_CONCURRENCY,
      fetchSeedDocument,
    ),
    mapConcurrent(
      negativeSeeds,
      DETAIL_CONCURRENCY,
      fetchSeedDocument,
    ),
  ]);

  const positiveDocuments = positiveResults.filter(
    (document): document is Document => document !== null,
  );

  const negativeDocuments = negativeResults.filter(
    (document): document is Document => document !== null,
  );

  if (positiveDocuments.length < MIN_CLUSTER_SIZE) {
    return [];
  }

  const clusters = clusterDocuments(positiveDocuments);

  if (clusters.length === 0) return [];

  const candidates = await retrieveCandidates(
    type,
    clusters,
    recommendations,
  );

  if (candidates.size === 0) return [];

  const excluded = getExcludedIds(type, feedback);

  /*
   * Keep For You separate from narrative shelves.
   */
  for (const item of recommendations.slice(0, 12)) {
    excluded.add(keyOf(item));
  }

  const candidateList = [...candidates.values()].filter(
    (candidate) => candidate.item.mediaType === type,
  );

  const used = new Set(excluded);
  const usedTitles = new Set<string>();
  const rows: NarrativeHomepageRow[] = [];

  for (let index = 0; index < clusters.length; index++) {
    const cluster = clusters[index];

    const title = generateDynamicShelfTitle(cluster);

    /*
     * No weak or metadata-only title gets a shelf.
     * Better to show fewer meaningful rows than fabricate labels.
     */
    if (!title) continue;

    const normalizedTitle = normalize(title);

    if (usedTitles.has(normalizedTitle)) continue;

    const ranked = scoreClusterCandidates(
      cluster,
      index,
      candidateList,
      positiveDocuments,
      negativeDocuments,
      excluded,
      used,
    );

    const items = selectDiverse(ranked, used);

    if (items.length < MIN_ITEMS_PER_ROW) continue;

    usedTitles.add(normalizedTitle);

    for (const item of items) {
      used.add(keyOf(item));
    }

    rows.push({
      id: `narrative-${index}-${normalizedTitle.replace(/\s+/g, "-")}`,
      title,
      reason: buildReason(cluster),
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
  keywordCache.clear();
}
