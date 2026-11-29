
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

const DETAIL_CACHE_TTL = 12 * 60 * 60 * 1000;
const KEYWORD_CACHE_TTL = 7 * 24 * 60 * 60 * 1000;

const REQUEST_TIMEOUT = 5500;

const MAX_POSITIVE_SEEDS = 12;
const MAX_NEGATIVE_SEEDS = 5;

const MAX_CLUSTERS = 6;
const MIN_CLUSTER_SIZE = 2;
const MIN_CLUSTER_SIMILARITY = 0.17;

const MAX_ROWS = 4;
const MAX_ITEMS_PER_ROW = 18;
const MIN_ITEMS_PER_ROW = 4;

const MAX_DISCOVERY_QUERIES = 8;
const DETAIL_CONCURRENCY = 4;
const DISCOVERY_CONCURRENCY = 4;

type ConceptId =
  | "existential"
  | "psychological"
  | "identity"
  | "moral"
  | "social"
  | "power"
  | "reality"
  | "grief"
  | "obsession"
  | "investigation"
  | "agency"
  | "humanity";

type ConceptDefinition = {
  id: ConceptId;
  label: string;
  heading: string;
  terms: string[];
  searchKeywords: string[];
};

type NarrativeDocument = {
  item: RecommendationItem;
  weight: number;
  timestamp: string;
  keywords: string[];
  keywordSet: Set<string>;
  concepts: Map<string, number>;
};

type PositiveSeed = {
  vector: FeedbackVector;
  weight: number;
};

type NarrativeCluster = {
  id: string;
  documents: NarrativeDocument[];
  conceptMass: Map<string, number>;
  keywordCounts: Map<
    string,
    {
      name: string;
      count: number;
      weight: number;
    }
  >;
  keywordUnion: Set<string>;
  strength: number;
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
  clusterId: string;
  keyword: string;
};

type CacheEntry<T> = {
  expiresAt: number;
  value: T;
};

/* =========================================================
   NARRATIVE CONCEPT MODEL
   ========================================================= */

/*
 * These are narrative dimensions, not genres.
 *
 * A film can be a crime thriller, science-fiction drama,
 * historical film or mystery and still share the same
 * underlying narrative interests.
 *
 * Multiple independent dimensions can describe one title.
 */

const CONCEPTS: ConceptDefinition[] = [
  {
    id: "existential",
    label: "existential and philosophical questions",
    heading: "Stories That Ask Bigger Questions",
    terms: [
      "existential",
      "existentialism",
      "philosophy",
      "philosophical",
      "meaning of life",
      "search for meaning",
      "purpose of life",
      "human condition",
      "absurdism",
      "nihilism",
      "free will",
      "mortality",
      "consciousness",
      "meaningless",
      "faith",
      "belief",
      "afterlife",
      "spiritual crisis",
      "what it means to be human",
    ],
    searchKeywords: [
      "existentialism",
      "philosophy",
      "philosophical",
    ],
  },
  {
    id: "psychological",
    label: "psychological tension and inner conflict",
    heading: "Inside the Human Mind",
    terms: [
      "psychological",
      "psychological thriller",
      "inner demons",
      "paranoia",
      "delusion",
      "hallucination",
      "obsessive",
      "obsession",
      "mental breakdown",
      "mind games",
      "unreliable narrator",
      "manipulation",
      "gaslighting",
      "madness",
      "split personality",
      "alter ego",
      "psychological conflict",
      "inner conflict",
    ],
    searchKeywords: [
      "psychological thriller",
      "psychological drama",
      "paranoia",
    ],
  },
  {
    id: "identity",
    label: "identity and the search for the self",
    heading: "The Search for the Self",
    terms: [
      "identity",
      "identity crisis",
      "personal identity",
      "self discovery",
      "self discovery journey",
      "dual identity",
      "secret identity",
      "double life",
      "amnesia",
      "memory loss",
      "false memories",
      "doppelganger",
      "impostor",
      "transformation",
      "selfhood",
      "loss of identity",
    ],
    searchKeywords: [
      "identity",
      "amnesia",
      "identity crisis",
    ],
  },
  {
    id: "moral",
    label: "moral ambiguity and difficult choices",
    heading: "Where Right and Wrong Collide",
    terms: [
      "moral dilemma",
      "moral ambiguity",
      "morality",
      "ethical dilemma",
      "ethical conflict",
      "conscience",
      "guilt",
      "betrayal",
      "complicity",
      "justice",
      "revenge",
      "vengeance",
      "redemption",
      "sacrifice",
      "corrupt morality",
      "moral consequences",
    ],
    searchKeywords: [
      "moral dilemma",
      "moral ambiguity",
      "corruption",
    ],
  },
  {
    id: "social",
    label: "social criticism and the human condition",
    heading: "Beneath the Surface of Society",
    terms: [
      "social commentary",
      "social criticism",
      "class struggle",
      "class conflict",
      "capitalism",
      "inequality",
      "social inequality",
      "conformity",
      "rebellion",
      "alienation",
      "oppression",
      "dystopia",
      "totalitarianism",
      "propaganda",
      "surveillance",
      "authoritarianism",
      "human nature",
      "society",
    ],
    searchKeywords: [
      "social commentary",
      "dystopia",
      "alienation",
    ],
  },
  {
    id: "power",
    label: "power, corruption and control",
    heading: "The Cost of Power",
    terms: [
      "power struggle",
      "corruption",
      "political corruption",
      "institutional corruption",
      "abuse of power",
      "ambition",
      "control",
      "conspiracy",
      "secret society",
      "organized crime",
      "corporate corruption",
      "political intrigue",
      "authoritarian",
      "manipulation",
      "cult",
      "totalitarian",
      "surveillance state",
    ],
    searchKeywords: [
      "conspiracy",
      "political intrigue",
      "corruption",
    ],
  },
  {
    id: "reality",
    label: "memory, perception and fractured reality",
    heading: "When Reality Starts to Fracture",
    terms: [
      "memory",
      "memory loss",
      "false memory",
      "dream",
      "dreams",
      "dreamlike",
      "reality",
      "illusion",
      "simulation",
      "time loop",
      "time travel",
      "alternate reality",
      "unreliable narration",
      "perception",
      "consciousness",
      "distorted reality",
      "false reality",
    ],
    searchKeywords: [
      "memory",
      "dream",
      "alternate reality",
    ],
  },
  {
    id: "grief",
    label: "grief, loneliness and emotional weight",
    heading: "The Weight We Carry",
    terms: [
      "grief",
      "loss",
      "mourning",
      "bereavement",
      "regret",
      "loneliness",
      "isolation",
      "estrangement",
      "abandonment",
      "alienation",
      "family secret",
      "trauma",
      "emotional scars",
      "past trauma",
      "unresolved grief",
    ],
    searchKeywords: [
      "isolation",
      "grief",
      "loneliness",
    ],
  },
  {
    id: "obsession",
    label: "obsession, ambition and personal descent",
    heading: "The Edge of Obsession",
    terms: [
      "obsession",
      "obsessed",
      "fixation",
      "revenge",
      "vengeance",
      "revenge story",
      "ambition",
      "downfall",
      "self destruction",
      "descent into madness",
      "compulsion",
      "desperation",
      "fatal obsession",
      "personal downfall",
    ],
    searchKeywords: [
      "obsession",
      "revenge",
      "downfall",
    ],
  },
  {
    id: "investigation",
    label: "the search for truth and hidden realities",
    heading: "Truth Has a Dark Side",
    terms: [
      "investigation",
      "detective",
      "mystery",
      "conspiracy",
      "hidden truth",
      "cover up",
      "unsolved mystery",
      "secret",
      "secrets",
      "truth",
      "murder investigation",
      "whistleblower",
      "corruption scandal",
      "investigative journalism",
    ],
    searchKeywords: [
      "conspiracy",
      "mystery",
      "investigation",
    ],
  },
  {
    id: "agency",
    label: "choice, fate and consequence",
    heading: "Choice, Fate and Consequence",
    terms: [
      "fate",
      "destiny",
      "free will",
      "choices",
      "consequences",
      "responsibility",
      "sacrifice",
      "survival",
      "redemption",
      "moral choice",
      "point of no return",
      "inevitable",
      "predestination",
    ],
    searchKeywords: [
      "fate",
      "destiny",
      "free will",
    ],
  },
  {
    id: "humanity",
    label: "human nature and complicated relationships",
    heading: "What Makes Us Human",
    terms: [
      "human nature",
      "humanity",
      "human connection",
      "family conflict",
      "father son",
      "mother daughter",
      "friendship",
      "loyalty",
      "relationships",
      "fatherhood",
      "motherhood",
      "family bonds",
      "betrayal",
      "human behavior",
      "compassion",
    ],
    searchKeywords: [
      "human nature",
      "family conflict",
      "human relationships",
    ],
  },
];

/* Explicit key typing fixes the reported TypeScript error. */
const CONCEPT_BY_ID = new Map<string, ConceptDefinition>(
  CONCEPTS.map((concept) => [
    concept.id,
    concept,
  ]),
);

const STOP_KEYWORDS = new Set([
  "based on novel",
  "based on book",
  "based on comic",
  "based on true story",
  "woman director",
  "independent film",
  "based on play",
  "male protagonist",
  "female protagonist",
]);

/* =========================================================
   GENERAL HELPERS
   ========================================================= */

function normalize(value: string): string {
  return value
    .toLowerCase()
    .trim()
    .replace(/&/g, "and")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function slug(value: string): string {
  return normalize(value).replace(/\s+/g, "-");
}

function clamp(
  value: number,
  minimum: number,
  maximum: number,
): number {
  return Math.min(
    maximum,
    Math.max(minimum, value),
  );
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
  return typeof value === "string"
    ? value
    : "";
}

function asNumber(value: unknown): number {
  return typeof value === "number" &&
    Number.isFinite(value)
    ? value
    : 0;
}

function containsPhrase(
  normalizedText: string,
  phrase: string,
): boolean {
  const normalizedPhrase = normalize(phrase);

  if (!normalizedPhrase) return false;

  return (
    ` ${normalizedText} `.includes(
      ` ${normalizedPhrase} `,
    )
  );
}

function getMediaKey(
  item: Pick<RecommendationItem, "mediaType" | "id">,
): string {
  return `${item.mediaType}:${item.id}`;
}

function getTimestampAgeDays(timestamp: string): number {
  const parsed = new Date(timestamp).getTime();

  if (!Number.isFinite(parsed)) {
    return 180;
  }

  return Math.max(
    0,
    (Date.now() - parsed) / 86_400_000,
  );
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
   NARRATIVE DOCUMENT EXTRACTION
   ========================================================= */

function extractKeywords(raw: unknown): string[] {
  const root = asRecord(raw);

  if (!root) return [];

  const list = Array.isArray(root.keywords)
    ? root.keywords
    : Array.isArray(root.results)
      ? root.results
      : [];

  return list
    .map((entry) => {
      const record = asRecord(entry);
      return asString(record?.name).trim();
    })
    .filter(Boolean)
    .filter((name) => {
      const key = normalize(name);

      return (
        key.length >= 3 &&
        !STOP_KEYWORDS.has(key)
      );
    })
    .slice(0, 30);
}

function buildConceptVector(
  overview: string,
  keywords: string[],
): Map<string, number> {
  const vector = new Map<string, number>();

  const normalizedOverview = normalize(overview);
  const normalizedTags = keywords.map(normalize);

  for (const concept of CONCEPTS) {
    const synopsisHits = concept.terms.filter(
      (term) =>
        containsPhrase(normalizedOverview, term),
    ).length;

    const tagHits = normalizedTags.filter(
      (tag) =>
        concept.terms.some(
          (term) => containsPhrase(tag, term),
        ),
    ).length;

    const value = Math.min(
      4,
      synopsisHits * 0.7 +
        tagHits * 1.25,
    );

    if (value > 0) {
      vector.set(concept.id, value);
    }
  }

  return vector;
}

function buildNarrativeDocument(
  item: RecommendationItem,
  keywords: string[],
  weight: number,
  timestamp = "",
): NarrativeDocument {
  const cleanKeywords = [
    ...new Set(
      keywords
        .map((keyword) => keyword.trim())
        .filter(Boolean),
    ),
  ];

  const keywordSet = new Set(
    cleanKeywords
      .map(normalize)
      .filter(Boolean),
  );

  return {
    item,
    weight,
    timestamp,
    keywords: cleanKeywords,
    keywordSet,
    concepts: buildConceptVector(
      item.overview ?? "",
      cleanKeywords,
    ),
  };
}

/* =========================================================
   DETAIL ENRICHMENT
   ========================================================= */

const detailCache = new Map<
  string,
  CacheEntry<NarrativeDocument>
>();

const detailInFlight = new Map<
  string,
  Promise<NarrativeDocument | null>
>();

async function fetchNarrativeDetail(
  seed: PositiveSeed,
): Promise<NarrativeDocument | null> {
  const vector = seed.vector;
  const key = getMediaKey(vector);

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

    const keywordRoot = asRecord(raw.keywords);

    const keywords = extractKeywords(keywordRoot);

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
            .map((entry) => asNumber(asRecord(entry)?.id))
            .filter((id) => id > 0)
        : [],
    };

    const document = buildNarrativeDocument(
      item,
      keywords,
      seed.weight,
      vector.timestamp,
    );

    detailCache.set(key, {
      expiresAt: Date.now() + DETAIL_CACHE_TTL,
      value: document,
    });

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
   FEEDBACK INTERPRETATION
   ========================================================= */

function getPositiveSeedWeight(
  vector: FeedbackVector,
): number {
  const ageDays = getTimestampAgeDays(
    vector.timestamp,
  );

  const recency = Math.pow(
    0.5,
    ageDays / 180,
  );

  const explicitLike =
    vector.explicitFeedback === "like"
      ? 0.65
      : 0;

  const watchlistOnly =
    vector.watchlisted &&
    vector.progress < 0.12 &&
    !vector.completed &&
    vector.explicitFeedback !== "like";

  const watchlistPenalty = watchlistOnly
    ? 0.45
    : 1;

  return clamp(
    (
      vector.positive * 0.85 +
      vector.weight * 0.35 +
      explicitLike
    ) *
      (0.7 + recency * 0.3) *
      watchlistPenalty,
    0.1,
    3,
  );
}

function selectPositiveSeeds(
  vectors: FeedbackVector[],
): PositiveSeed[] {
  return vectors
    .filter((vector) => {
      if (vector.confidence < 0.12) return false;

      if (vector.positive <= vector.negative + 0.02) {
        return false;
      }

      if (
        vector.explicitFeedback === "dislike" ||
        vector.explicitFeedback === "not_interested"
      ) {
        return false;
      }

      return (
        vector.label >= 0.58 ||
        vector.explicitFeedback === "like"
      );
    })
    .map((vector) => ({
      vector,
      weight: getPositiveSeedWeight(vector),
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
   VECTOR AND CLUSTER MATHEMATICS
   ========================================================= */

function cosineSimilarity(
  left: Map<string, number>,
  right: Map<string, number>,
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

  for (const [key, value] of left) {
    dot += value * (right.get(key) ?? 0);
  }

  const denominator =
    Math.sqrt(leftMagnitude) *
    Math.sqrt(rightMagnitude);

  return denominator > 0
    ? clamp(dot / denominator, 0, 1)
    : 0;
}

function jaccardSimilarity(
  left: Set<string>,
  right: Set<string>,
): number {
  if (left.size === 0 || right.size === 0) {
    return 0;
  }

  let intersection = 0;

  for (const value of left) {
    if (right.has(value)) {
      intersection++;
    }
  }

  const union = new Set([
    ...left,
    ...right,
  ]).size;

  return union > 0
    ? intersection / union
    : 0;
}

function getDocumentClusterSimilarity(
  document: NarrativeDocument,
  cluster: NarrativeCluster,
): number {
  const conceptSimilarity = cosineSimilarity(
    document.concepts,
    cluster.conceptMass,
  );

  const keywordSimilarity = jaccardSimilarity(
    document.keywordSet,
    cluster.keywordUnion,
  );

  return (
    conceptSimilarity * 0.84 +
    keywordSimilarity * 0.16
  );
}

function addDocumentToCluster(
  cluster: NarrativeCluster,
  document: NarrativeDocument,
): void {
  cluster.documents.push(document);

  for (const [concept, value] of document.concepts) {
    cluster.conceptMass.set(
      concept,
      (cluster.conceptMass.get(concept) ?? 0) +
        value * document.weight,
    );
  }

  for (const keyword of document.keywordSet) {
    cluster.keywordUnion.add(keyword);

    const existing = cluster.keywordCounts.get(keyword);

    if (existing) {
      existing.count++;
      existing.weight += document.weight;
    } else {
      const displayName =
        document.keywords.find(
          (name) => normalize(name) === keyword,
        ) ?? keyword;

      cluster.keywordCounts.set(keyword, {
        name: displayName,
        count: 1,
        weight: document.weight,
      });
    }
  }

  cluster.strength =
    Math.log1p(cluster.documents.length) * 0.55 +
    Math.log1p(
      [...cluster.conceptMass.values()]
        .reduce((sum, value) => sum + value, 0),
    ) * 0.45;
}

function buildNarrativeClusters(
  documents: NarrativeDocument[],
): NarrativeCluster[] {
  const ordered = [...documents].sort(
    (a, b) => b.weight - a.weight,
  );

  const clusters: NarrativeCluster[] = [];

  for (const document of ordered) {
    let bestCluster: NarrativeCluster | null = null;
    let bestSimilarity = 0;

    for (const cluster of clusters) {
      const similarity = getDocumentClusterSimilarity(
        document,
        cluster,
      );

      if (similarity > bestSimilarity) {
        bestSimilarity = similarity;
        bestCluster = cluster;
      }
    }

    if (
      bestCluster &&
      bestSimilarity >= MIN_CLUSTER_SIMILARITY
    ) {
      addDocumentToCluster(
        bestCluster,
        document,
      );

      continue;
    }

    if (clusters.length >= MAX_CLUSTERS) {
      continue;
    }

    const cluster: NarrativeCluster = {
      id: `narrative-${clusters.length + 1}`,
      documents: [],
      conceptMass: new Map(),
      keywordCounts: new Map(),
      keywordUnion: new Set(),
      strength: 0,
    };

    addDocumentToCluster(
      cluster,
      document,
    );

    clusters.push(cluster);
  }

  return clusters
    .filter((cluster) => {
      if (cluster.documents.length < MIN_CLUSTER_SIZE) {
        return false;
      }

      const hasConcepts = cluster.conceptMass.size > 0;

      const hasSharedKeywords = [
        ...cluster.keywordCounts.values(),
      ].some((entry) => entry.count >= 2);

      return hasConcepts || hasSharedKeywords;
    })
    .sort((a, b) => b.strength - a.strength)
    .slice(0, MAX_ROWS);
}

/* =========================================================
   CLUSTER INTERPRETATION
   ========================================================= */

function getTopConcepts(
  cluster: NarrativeCluster,
): ConceptDefinition[] {
  return [...cluster.conceptMass.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([id]) => CONCEPT_BY_ID.get(id))
    .filter(
      (concept): concept is ConceptDefinition =>
        Boolean(concept),
    );
}

function getDiscoveryTerms(
  cluster: NarrativeCluster,
): string[] {
  const sharedKeywords = [
    ...cluster.keywordCounts.values(),
  ]
    .filter((entry) => entry.count >= 2)
    .sort((a, b) => b.weight - a.weight)
    .map((entry) => entry.name);

  const conceptKeywords = getTopConcepts(cluster)
    .flatMap((concept) => concept.searchKeywords);

  const result: string[] = [];
  const seen = new Set<string>();

  for (const keyword of [
    ...conceptKeywords,
    ...sharedKeywords,
  ]) {
    const key = normalize(keyword);

    if (
      !key ||
      key.length < 3 ||
      seen.has(key)
    ) {
      continue;
    }

    seen.add(key);
    result.push(keyword);
  }

  return result.slice(0, 2);
}

function getClusterHeading(
  cluster: NarrativeCluster,
  usedHeadings: Set<string>,
): string {
  const concepts = getTopConcepts(cluster);

  const first = concepts[0];

  if (!first) {
    return "Stories with a Similar Narrative Pulse";
  }

  if (!usedHeadings.has(first.heading)) {
    usedHeadings.add(first.heading);
    return first.heading;
  }

  const second = concepts[1];

  if (second && !usedHeadings.has(second.heading)) {
    usedHeadings.add(second.heading);
    return second.heading;
  }

  return `${first.heading}: Another Perspective`;
}

function getClusterReason(
  cluster: NarrativeCluster,
): string {
  const concepts = getTopConcepts(cluster);

  const labels = concepts
    .slice(0, 2)
    .map((concept) => concept.label);

  const themeDescription = labels.length > 0
    ? labels.join(" and ")
    : "recurring narrative patterns";

  return (
    `Built from ${cluster.documents.length} distinct titles ` +
    `you engaged with, sharing ${themeDescription}.`
  );
}

/* =========================================================
   KEYWORD RESOLUTION AND DISCOVERY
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

  const match = (response?.results ?? []).find(
    (entry) =>
      typeof entry.id === "number" &&
      typeof entry.name === "string" &&
      normalize(entry.name) === key,
  );

  const id =
    typeof match?.id === "number"
      ? match.id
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
  const minimumVotes = type === "movie"
    ? "40"
    : "20";

  const response = await tmdb<{
    results?: Array<Record<string, unknown>>;
  }>(`/discover/${type}`, {
    language: "en-US",
    include_adult: "false",
    sort_by: "vote_average.desc",
    "vote_count.gte": minimumVotes,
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
  clusterId?: string,
): void {
  const key = getMediaKey(item);

  const existing = candidates.get(key);

  if (!existing) {
    candidates.set(key, {
      item,
      clusterSources: new Set(
        clusterId ? [clusterId] : [],
      ),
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

  if (clusterId) {
    existing.clusterSources.add(clusterId);
  }
}

async function retrieveCandidatePool(
  type: ContentType,
  clusters: NarrativeCluster[],
  recommendations: RecommendationItem[],
): Promise<Map<string, CandidateRecord>> {
  const candidates = new Map<string, CandidateRecord>();

  /*
   * The first 12 recommendations belong to For You.
   * Only the remaining recommendations are eligible here.
   */

  for (const item of recommendations.slice(12)) {
    if (item.mediaType === type) {
      addCandidate(candidates, item);
    }
  }

  const requests: DiscoveryRequest[] = [];
  const seenQueries = new Set<string>();

  for (const cluster of clusters) {
    for (const keyword of getDiscoveryTerms(cluster)) {
      const key = normalize(keyword);

      if (seenQueries.has(key)) continue;

      seenQueries.add(key);

      requests.push({
        clusterId: cluster.id,
        keyword,
      });

      if (requests.length >= MAX_DISCOVERY_QUERIES) {
        break;
      }
    }

    if (requests.length >= MAX_DISCOVERY_QUERIES) {
      break;
    }
  }

  const discoveryResults = await mapWithConcurrency(
    requests,
    DISCOVERY_CONCURRENCY,
    async (request) => {
      const keywordId = await resolveKeywordId(
        request.keyword,
      );

      if (!keywordId) {
        return {
          clusterId: request.clusterId,
          items: [] as RecommendationItem[],
        };
      }

      const items = await fetchKeywordCandidates(
        type,
        keywordId,
      );

      return {
        clusterId: request.clusterId,
        items,
      };
    },
  );

  for (const result of discoveryResults) {
    for (const item of result.items) {
      addCandidate(
        candidates,
        item,
        result.clusterId,
      );
    }
  }

  return candidates;
}

/* =========================================================
   EXCLUSION LAYER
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
    // History is optional.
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

/* =========================================================
   MULTI-SIGNAL CANDIDATE SCORING
   ========================================================= */

function getQualityScore(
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

  /*
   * Bayesian shrinkage prevents a tiny vote count with
   * a very high rating from dominating established titles.
   */

  const voteConfidence =
    votes / (votes + 70);

  const adjustedRating =
    rating * voteConfidence +
    0.6 * (1 - voteConfidence);

  const popularity = Math.max(
    0,
    item.popularity ?? 0,
  );

  const popularitySignal = clamp(
    Math.log1p(popularity) /
      Math.log1p(1500),
    0,
    1,
  );

  return clamp(
    adjustedRating * 0.85 +
      popularitySignal * 0.15,
    0,
    1,
  );
}

function buildNegativeConceptVector(
  documents: NarrativeDocument[],
): Map<string, number> {
  const result = new Map<string, number>();

  for (const document of documents) {
    for (const [concept, value] of document.concepts) {
      result.set(
        concept,
        (result.get(concept) ?? 0) +
          value * document.weight,
      );
    }
  }

  return result;
}

function scoreCandidatesForCluster(
  cluster: NarrativeCluster,
  candidates: CandidateRecord[],
  negativeDocuments: NarrativeDocument[],
  recommendationRanks: Map<string, number>,
  suppressed: Set<string>,
): ScoredCandidate[] {
  const items = candidates
    .map((candidate) => candidate.item)
    .filter(
      (item) =>
        item.mediaType === candidates[0]?.item.mediaType,
    );

  if (items.length === 0) return [];

  const positiveSynopsisSeeds: SynopsisSeed[] =
    cluster.documents
      .filter((document) =>
        Boolean(document.item.overview?.trim()),
      )
      .map((document) => ({
        item: document.item,
        weight: document.weight,
      }));

  const negativeSynopsisSeeds: SynopsisSeed[] =
    negativeDocuments
      .filter((document) =>
        Boolean(document.item.overview?.trim()),
      )
      .map((document) => ({
        item: document.item,
        weight: document.weight,
      }));

  const synopsisScores = getSynopsisSimilarityScores(
    items,
    positiveSynopsisSeeds,
    negativeSynopsisSeeds,
  );

  const negativeConceptVector =
    buildNegativeConceptVector(negativeDocuments);

  const scored: ScoredCandidate[] = [];

  for (const candidate of candidates) {
    const item = candidate.item;
    const key = getMediaKey(item);

    if (suppressed.has(key)) continue;

    const document = buildNarrativeDocument(
      item,
      [],
      1,
    );

    const conceptScore = cosineSimilarity(
      document.concepts,
      cluster.conceptMass,
    );

    const synopsisScore = Math.max(
      0,
      synopsisScores.get(key) ?? 0,
    );

    const queryEvidence =
      candidate.clusterSources.has(cluster.id)
        ? 1
        : 0;

    const negativeScore = cosineSimilarity(
      document.concepts,
      negativeConceptVector,
    );

    const recommendationRank =
      recommendationRanks.get(key);

    const recommendationSignal =
      recommendationRank === undefined
        ? 0
        : clamp(
            1 - recommendationRank / 30,
            0,
            1,
          );

    /*
     * Narrative relevance is the main signal.
     * Popularity and recommendation position only help
     * distinguish candidates with comparable story fit.
     */

    const evidence =
      conceptScore * 0.42 +
      synopsisScore * 0.34 +
      queryEvidence * 0.16;

    if (evidence < 0.075) continue;

    const score =
      evidence +
      recommendationSignal * 0.045 +
      getQualityScore(item) * 0.055 -
      negativeScore * 0.11;

    scored.push({
      item,
      score,
    });
  }

  return scored.sort(
    (a, b) => b.score - a.score,
  );
}

/* =========================================================
   WITHIN-ROW DIVERSITY
   ========================================================= */

function selectDiverseItems(
  ranked: ScoredCandidate[],
  used: Set<string>,
): RecommendationItem[] {
  const remaining = ranked.filter(
    ({ item }) => !used.has(getMediaKey(item)),
  );

  const selected: RecommendationItem[] = [];
  const genreCounts = new Map<number, number>();

  while (
    remaining.length > 0 &&
    selected.length < MAX_ITEMS_PER_ROW
  ) {
    let bestIndex = -1;
    let bestScore = Number.NEGATIVE_INFINITY;

    for (let index = 0; index < remaining.length; index++) {
      const candidate = remaining[index];

      let adjustedScore = candidate.score;

      for (const genreId of candidate.item.genre_ids ?? []) {
        const count = genreCounts.get(genreId) ?? 0;

        if (count >= 4) {
          adjustedScore -= 0.065;
        } else if (count >= 3) {
          adjustedScore -= 0.03;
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

  /*
   * Two distinct positively engaged titles are the minimum
   * evidence for discovering a recurring narrative interest.
   */

  if (positiveSeeds.length < MIN_CLUSTER_SIZE) {
    return [];
  }

  const negativeSeeds = selectNegativeSeeds(
    feedbackVectors,
  );

  const [
    positiveDocuments,
    negativeDocuments,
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

  const validPositiveDocuments =
    positiveDocuments.filter(
      (document): document is NarrativeDocument =>
        document !== null,
    );

  if (validPositiveDocuments.length < MIN_CLUSTER_SIZE) {
    return [];
  }

  const validNegativeDocuments =
    negativeDocuments.filter(
      (document): document is NarrativeDocument =>
        document !== null,
    );

  const clusters = buildNarrativeClusters(
    validPositiveDocuments,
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

  /*
   * Reserve the entire For You shelf before generating
   * any narrative shelves. This creates one global exclusion
   * boundary instead of deduplicating each row independently.
   */

  for (const item of recommendations.slice(0, 12)) {
    suppressed.add(getMediaKey(item));
  }

  const recommendationRanks = new Map<string, number>();

  recommendations.forEach((item, index) => {
    recommendationRanks.set(
      getMediaKey(item),
      index,
    );
  });

  const used = new Set<string>(suppressed);
  const rows: NarrativeHomepageRow[] = [];
  const usedHeadings = new Set<string>();

  for (const cluster of clusters) {
    const ranked = scoreCandidatesForCluster(
      cluster,
      candidates,
      validNegativeDocuments,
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

    for (const item of selected) {
      used.add(getMediaKey(item));
    }

    const heading = getClusterHeading(
      cluster,
      usedHeadings,
    );

    const primaryConcept = getTopConcepts(cluster)[0];

    rows.push({
      id: `narrative-${slug(primaryConcept?.id ?? "discovery")}-${rows.length + 1}`,
      title: heading,
      reason: getClusterReason(cluster),
      items: selected,
      affinity: cluster.strength,
      family: primaryConcept ? "theme" : "discovery",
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
