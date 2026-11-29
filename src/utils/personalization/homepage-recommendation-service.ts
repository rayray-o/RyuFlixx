
"use client";

import { env } from "@/utils/env";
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
import { getAllExplicitFeedback } from "@/utils/personalization/explicit-feedback-engine";

/* =========================================================
   CONFIGURATION
   ========================================================= */

const BASE_URL = "https://api.themoviedb.org/3";

const GENERATION_CACHE_TTL = 8 * 60 * 1000;
const SNAPSHOT_TTL = 5 * 60 * 1000;

const MAX_ROWS = 9;
const MAX_ITEMS_PER_ROW = 18;
const MIN_ITEMS_PER_ROW = 4;

const MAX_CANDIDATES = 18;
const MAX_PARALLEL_REQUESTS = 3;

const REQUEST_TIMEOUT = 5500;

type RawItem = Record<string, unknown>;

type RowFamily =
  | "genre"
  | "theme"
  | "people"
  | "language"
  | "country"
  | "era"
  | "fresh"
  | "discovery";

export type HomepageRow = {
  id: string;
  title: string;
  reason: string;
  items: RecommendationItem[];
  affinity: number;
  family: RowFamily;
};

type RowCandidate = {
  id: string;
  title: string;
  reason: string;
  family: RowFamily;
  affinity: number;
  params: Record<string, string>;
  specificity: number;
};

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

const generationCache = new Map<string, CacheEntry>();
const generationInFlight = new Map<string, Promise<HomepageRow[]>>();

const snapshotCache = new Map<string, SnapshotEntry>();
const snapshotInFlight = new Map<string, Promise<void>>();

const listeners = new Map<
  string,
  Set<HomepageRecommendationListener>
>();

const DB_NAME = "ryuflix-homepage-recommendations";
const DB_VERSION = 1;
const DB_STORE = "snapshots";
const SNAPSHOT_BASE_KEY = "ryuflix_homepage_recommendations_v3";

let databasePromise: Promise<IDBDatabase | null> | null = null;

/* =========================================================
   CATALOGUE METADATA
   ========================================================= */

const MOVIE_GENRES: Record<string, number> = {
  action: 28,
  adventure: 12,
  animation: 16,
  comedy: 35,
  crime: 80,
  documentary: 99,
  drama: 18,
  family: 10751,
  fantasy: 14,
  history: 36,
  horror: 27,
  music: 10402,
  mystery: 9648,
  romance: 10749,
  "science fiction": 878,
  thriller: 53,
  war: 10752,
  western: 37,
};

const TV_GENRES: Record<string, number> = {
  action: 10759,
  adventure: 10759,
  animation: 16,
  comedy: 35,
  crime: 80,
  documentary: 99,
  drama: 18,
  family: 10751,
  fantasy: 10765,
  history: 10768,
  horror: 9648,
  music: 10463,
  mystery: 9648,
  romance: 18,
  "science fiction": 10765,
  thriller: 9648,
  war: 10768,
  western: 37,
};

const GENRE_NAMES: Record<number, string> = {
  12: "Adventure",
  14: "Fantasy",
  16: "Animation",
  18: "Drama",
  27: "Horror",
  28: "Action",
  35: "Comedy",
  36: "History",
  37: "Western",
  53: "Thriller",
  80: "Crime",
  99: "Documentary",
  878: "Science Fiction",
  9648: "Mystery",
  10402: "Music",
  10749: "Romance",
  10751: "Family",
  10752: "War",
  10759: "Action & Adventure",
  10765: "Sci-Fi & Fantasy",
  10768: "War & Politics",
};

const LANGUAGE_NAMES: Record<string, string> = {
  en: "English",
  hi: "Hindi",
  ko: "Korean",
  ja: "Japanese",
  ta: "Tamil",
  te: "Telugu",
  ml: "Malayalam",
  bn: "Bengali",
  fr: "French",
  es: "Spanish",
  de: "German",
  it: "Italian",
  zh: "Chinese",
  th: "Thai",
  tr: "Turkish",
  ar: "Arabic",
  ru: "Russian",
  pt: "Portuguese",
};

const LANGUAGE_CODES: Record<string, string> = {
  english: "en",
  hindi: "hi",
  korean: "ko",
  japanese: "ja",
  tamil: "ta",
  telugu: "te",
  malayalam: "ml",
  bengali: "bn",
  french: "fr",
  spanish: "es",
  german: "de",
  italian: "it",
  chinese: "zh",
  thai: "th",
  turkish: "tr",
  arabic: "ar",
  russian: "ru",
  portuguese: "pt",
};

const COUNTRY_CODES: Record<string, string> = {
  "united states": "US",
  usa: "US",
  america: "US",
  india: "IN",
  "south korea": "KR",
  korea: "KR",
  japan: "JP",
  "united kingdom": "GB",
  uk: "GB",
  france: "FR",
  germany: "DE",
  spain: "ES",
  italy: "IT",
  china: "CN",
  thailand: "TH",
  turkey: "TR",
  canada: "CA",
  australia: "AU",
};

const COUNTRY_NAMES: Record<string, string> = {
  US: "United States",
  IN: "India",
  KR: "South Korea",
  JP: "Japan",
  GB: "United Kingdom",
  FR: "France",
  DE: "Germany",
  ES: "Spain",
  IT: "Italy",
  CN: "China",
  TH: "Thailand",
  TR: "Turkey",
  CA: "Canada",
  AU: "Australia",
};

/* =========================================================
   NORMALIZATION AND PROFILE ACCESS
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
  return Math.min(maximum, Math.max(minimum, value));
}

function getTasteProfile(): TasteProfile | null {
  if (typeof window === "undefined") return null;

  try {
    const raw = window.localStorage.getItem(
      "ryuflix_taste_profile",
    );

    if (!raw) return null;

    const parsed: unknown = JSON.parse(raw);

    if (!parsed || typeof parsed !== "object") {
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

type Signal = {
  name: string;
  score: number;
  id?: number;
};

function getPreferenceSignals(
  values: Record<string, number> | undefined,
  limit: number,
  minimumScore = 0,
): Signal[] {
  return Object.entries(values ?? {})
    .filter(([name, score]) =>
      name.trim().length > 0 &&
      Number.isFinite(score) &&
      score > minimumScore
    )
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([name, score]) => ({
      name,
      score,
    }));
}

function getTopSignals(
  values: Array<{
    name: string;
    score: number;
    id?: number;
  }> | undefined,
  limit: number,
): Signal[] {
  return (values ?? [])
    .filter((item) =>
      typeof item.name === "string" &&
      item.name.trim().length > 0 &&
      Number.isFinite(item.score) &&
      item.score > 0
    )
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((item) => ({
      name: item.name,
      score: item.score,
      id: item.id,
    }));
}

function mergeSignals(
  ...groups: Signal[][]
): Signal[] {
  const merged = new Map<string, Signal>();

  for (const group of groups) {
    for (const signal of group) {
      const key = normalize(signal.name);
      if (!key) continue;

      const existing = merged.get(key);

      if (existing) {
        existing.score += signal.score;
        existing.id ??= signal.id;
      } else {
        merged.set(key, { ...signal });
      }
    }
  }

  return [...merged.values()].sort(
    (a, b) => b.score - a.score,
  );
}

function getProfileFingerprint(
  profile: TasteProfile | null,
): string {
  if (!profile) return "cold-start";

  return JSON.stringify({
    confidence: profile.confidence,
    preferences: profile.preferences,
    summary: profile.summary,
    analyzed: profile.analyzed,
  });
}

/* =========================================================
   EXCLUSION AND ITEM NORMALIZATION
   ========================================================= */

function getExcludedIds(): Set<string> {
  const excluded = new Set<string>();

  try {
    for (const item of getWatchHistory()) {
      excluded.add(`${item.type}:${item.media_id}`);
    }
  } catch {
    // History is optional.
  }

  try {
    for (const item of getLocalWatchlist()) {
      excluded.add(`${item.type}:${item.id}`);
    }
  } catch {
    // Watchlist is optional.
  }

  return excluded;
}

function normalizeItem(
  raw: RawItem,
  type: ContentType,
): RecommendationItem | null {
  const id = Number(raw.id);

  if (!Number.isFinite(id) || id <= 0) {
    return null;
  }

  return {
    id,
    mediaType: type,

    title:
      typeof raw.title === "string"
        ? raw.title
        : undefined,

    name:
      typeof raw.name === "string"
        ? raw.name
        : undefined,

    poster_path:
      typeof raw.poster_path === "string"
        ? raw.poster_path
        : null,

    backdrop_path:
      typeof raw.backdrop_path === "string"
        ? raw.backdrop_path
        : null,

    vote_average: Number(raw.vote_average) || 0,
    vote_count: Number(raw.vote_count) || 0,
    popularity: Number(raw.popularity) || 0,

    release_date:
      typeof raw.release_date === "string"
        ? raw.release_date
        : undefined,

    first_air_date:
      typeof raw.first_air_date === "string"
        ? raw.first_air_date
        : undefined,

    genre_ids: Array.isArray(raw.genre_ids)
      ? raw.genre_ids.filter(
          (value): value is number =>
            typeof value === "number",
        )
      : [],

    overview:
      typeof raw.overview === "string"
        ? raw.overview
        : undefined,

    original_language:
      typeof raw.original_language === "string"
        ? raw.original_language
        : undefined,
  };
}

/* =========================================================
   TMDB REQUEST LAYER
   ========================================================= */

async function tmdb<T>(
  path: string,
  params?: Record<string, string>,
): Promise<T | null> {
  if (!env.NEXT_PUBLIC_TMDB_ACCESS_TOKEN) {
    return null;
  }

  const query = new URLSearchParams(params ?? {});
  const queryString = query.toString();

  const controller = new AbortController();

  const timeout = window.setTimeout(
    () => controller.abort(),
    REQUEST_TIMEOUT,
  );

  try {
    const response = await fetch(
      `${BASE_URL}${path}${queryString ? `?${queryString}` : ""}`,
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

async function resolveKeyword(
  name: string,
): Promise<number | null> {
  const response = await tmdb<{
    results?: RawItem[];
  }>("/search/keyword", {
    query: name,
    page: "1",
  });

  const match = (response?.results ?? []).find(
    (item) =>
      typeof item.name === "string" &&
      normalize(item.name) === normalize(name) &&
      typeof item.id === "number",
  );

  return typeof match?.id === "number"
    ? match.id
    : null;
}

async function resolvePerson(
  name: string,
): Promise<number | null> {
  const response = await tmdb<{
    results?: RawItem[];
  }>("/search/person", {
    query: name,
    page: "1",
  });

  const match = (response?.results ?? []).find(
    (item) =>
      typeof item.name === "string" &&
      normalize(item.name) === normalize(name) &&
      typeof item.id === "number",
  );

  return typeof match?.id === "number"
    ? match.id
    : null;
}

/* =========================================================
   INTELLIGENT ROW CANDIDATE GENERATION
   ========================================================= */

function getGenreId(
  type: ContentType,
  name: string,
  knownId?: number,
): number | null {
  if (knownId && knownId > 0) {
    return knownId;
  }

  const map = type === "movie"
    ? MOVIE_GENRES
    : TV_GENRES;

  return map[normalize(name)] ?? null;
}

function getLanguageCode(name: string): string | null {
  const normalized = normalize(name);

  if (/^[a-z]{2}$/.test(normalized)) {
    return normalized;
  }

  return LANGUAGE_CODES[normalized] ?? null;
}

function getCountryCode(name: string): string | null {
  const normalized = normalize(name);

  if (/^[a-z]{2}$/.test(normalized)) {
    return normalized.toUpperCase();
  }

  return COUNTRY_CODES[normalized] ?? null;
}

function getEraRange(
  era: string,
): [string, string] | null {
  const ranges: Record<string, [string, string]> = {
    "2020s": ["2020-01-01", "2029-12-31"],
    "2010s": ["2010-01-01", "2019-12-31"],
    "2000s": ["2000-01-01", "2009-12-31"],
    "1990s": ["1990-01-01", "1999-12-31"],
    "1980s": ["1980-01-01", "1989-12-31"],
    "1970s": ["1970-01-01", "1979-12-31"],
    "before 1970": ["1880-01-01", "1969-12-31"],
  };

  return ranges[normalize(era)] ?? null;
}

function makeCandidate(
  id: string,
  title: string,
  reason: string,
  family: RowFamily,
  affinity: number,
  params: Record<string, string>,
  specificity = 1,
): RowCandidate {
  return {
    id,
    title,
    reason,
    family,
    affinity,
    params,
    specificity,
  };
}

function buildCandidates(
  type: ContentType,
  profile: TasteProfile | null,
  recommendations: RecommendationItem[],
): RowCandidate[] {
  if (!profile) return [];

  const preferences = profile.preferences;

  const genres = mergeSignals(
    getPreferenceSignals(preferences.genres, 8),
    getTopSignals(profile.topGenres, 8),
  );

  const keywords = mergeSignals(
    getPreferenceSignals(preferences.keywords, 8),
    getTopSignals(profile.topKeywords, 8),
  );

  const directors = mergeSignals(
    getPreferenceSignals(preferences.directors, 5),
    getTopSignals(profile.topDirectors, 5),
  );

  const actors = mergeSignals(
    getPreferenceSignals(preferences.actors, 6),
    getTopSignals(profile.topActors, 6),
  );

  const languages = getPreferenceSignals(
    preferences.languages,
    5,
  );

  const countries = getPreferenceSignals(
    preferences.countries,
    5,
  );

  const eras = getPreferenceSignals(
    preferences.eras,
    4,
  );

  const candidates: RowCandidate[] = [];
  const seen = new Set<string>();

  const add = (candidate: RowCandidate) => {
    if (
      !Number.isFinite(candidate.affinity) ||
      candidate.affinity <= 0 ||
      seen.has(candidate.id)
    ) {
      return;
    }

    seen.add(candidate.id);
    candidates.push(candidate);
  };

  /* Genre interests */

  for (const genre of genres.slice(0, 5)) {
    const id = getGenreId(type, genre.name, genre.id);

    if (!id) continue;

    add(makeCandidate(
      `genre-${id}`,
      `More ${genre.name}`,
      `Selected from your established interest in ${genre.name.toLowerCase()}.`,
      "genre",
      genre.score * 1.0,
      { with_genres: String(id) },
      1,
    ));
  }

  /* Specific themes and story concepts */

  for (const keyword of keywords.slice(0, 4)) {
    add(makeCandidate(
      `theme-${slug(keyword.name)}`,
      `Stories involving ${keyword.name}`,
      `A recurring story element in titles that match your taste.`,
      "theme",
      keyword.score * 1.12,
      {},
      1.25,
    ));
  }

  /* Directors */

  for (const director of directors.slice(0, 3)) {
    add(makeCandidate(
      `director-${slug(director.name)}`,
      `More from ${director.name}`,
      `Based on your interest in this filmmaker's work.`,
      "people",
      director.score * 1.12,
      {},
      1.2,
    ));
  }

  /* Actors */

  for (const actor of actors.slice(0, 3)) {
    add(makeCandidate(
      `actor-${slug(actor.name)}`,
      `Featuring ${actor.name}`,
      `Selected from your viewing interest in this performer.`,
      "people",
      actor.score * 0.92,
      {},
      1.05,
    ));
  }

  /* Language preferences */

  for (const language of languages.slice(0, 3)) {
    const code = getLanguageCode(language.name);

    if (!code) continue;

    const name = LANGUAGE_NAMES[code] ?? language.name;

    add(makeCandidate(
      `language-${code}`,
      `${name} Stories`,
      `More titles in a language you frequently watch.`,
      "language",
      language.score * 0.78,
      { with_original_language: code },
      0.85,
    ));
  }

  /* Country preferences */

  for (const country of countries.slice(0, 2)) {
    const code = getCountryCode(country.name);

    if (!code) continue;

    const name = COUNTRY_NAMES[code] ?? country.name;

    add(makeCandidate(
      `country-${code}`,
      `${name} Cinema`,
      `More titles connected to a country represented in your viewing taste.`,
      "country",
      country.score * 0.72,
      { with_origin_country: code },
      0.8,
    ));
  }

  /* Era preferences */

  const datePrefix = type === "movie"
    ? "primary_release_date"
    : "first_air_date";

  for (const era of eras.slice(0, 2)) {
    const range = getEraRange(era.name);

    if (!range) continue;

    add(makeCandidate(
      `era-${slug(era.name)}`,
      `More from the ${era.name}`,
      `Your viewing patterns show an interest in this period.`,
      "era",
      era.score * 0.78,
      {
        [`${datePrefix}.gte`]: range[0],
        [`${datePrefix}.lte`]: range[1],
      },
      0.9,
    ));
  }

  /* Recent releases matching the strongest established genre */

  const strongestGenre = genres.find(
    (genre) => getGenreId(type, genre.name, genre.id) !== null,
  );

  if (strongestGenre) {
    const genreId = getGenreId(
      type,
      strongestGenre.name,
      strongestGenre.id,
    );

    if (genreId) {
      const year = new Date().getFullYear();

      add(makeCandidate(
        "fresh-matching-taste",
        "New releases in your kind of stories",
        "Recent releases filtered around one of your strongest established interests.",
        "fresh",
        strongestGenre.score * 0.9,
        {
          with_genres: String(genreId),
          [`${datePrefix}.gte`]: `${year - 1}-01-01`,
          [`${datePrefix}.lte`]: `${year + 1}-12-31`,
        },
        0.95,
      ));
    }
  }

  /* Recommendation-led discovery.
     These candidates use the recommendation engine's own results
     to find a useful adjacent shelf without fabricating a taste. */

  const recommendationGenres = new Map<number, number>();

  recommendations.forEach((item, index) => {
    if (item.mediaType !== type) return;

    const weight = Math.max(0.15, 1 - index * 0.025);

    for (const genreId of item.genre_ids ?? []) {
      recommendationGenres.set(
        genreId,
        (recommendationGenres.get(genreId) ?? 0) + weight,
      );
    }
  });

  const existingGenreIds = new Set(
    candidates
      .filter((candidate) => candidate.family === "genre")
      .map((candidate) => Number(candidate.params.with_genres)),
  );

  const adjacentGenres = [...recommendationGenres.entries()]
    .filter(([id]) => !existingGenreIds.has(id))
    .sort((a, b) => b[1] - a[1])
    .slice(0, 2);

  for (const [genreId, score] of adjacentGenres) {
    const name = GENRE_NAMES[genreId];

    if (!name) continue;

    add(makeCandidate(
      `adjacent-${genreId}`,
      `A little beyond your usual ${name.toLowerCase()} picks`,
      "A measured discovery shelf drawn from titles already ranked by your recommendation engine.",
      "discovery",
      score * 0.42,
      { with_genres: String(genreId) },
      0.65,
    ));
  }

  return candidates
    .sort((a, b) => b.affinity - a.affinity)
    .slice(0, MAX_CANDIDATES);
}

/* =========================================================
   CANDIDATE RESOLUTION AND RETRIEVAL
   ========================================================= */

async function resolveCandidate(
  candidate: RowCandidate,
): Promise<RowCandidate | null> {
  if (candidate.id.startsWith("theme-")) {
    const name = candidate.title.replace(
      "Stories involving ",
      "",
    );

    const id = await resolveKeyword(name);

    if (!id) return null;

    return {
      ...candidate,
      params: { with_keywords: String(id) },
    };
  }

  if (
    candidate.id.startsWith("director-") ||
    candidate.id.startsWith("actor-")
  ) {
    const name = candidate.title
      .replace("More from ", "")
      .replace("Featuring ", "");

    const id = await resolvePerson(name);

    if (!id) return null;

    return {
      ...candidate,
      params: candidate.id.startsWith("director-")
        ? { with_crew: String(id) }
        : { with_people: String(id) },
    };
  }

  return candidate;
}

async function fetchCandidateItems(
  type: ContentType,
  candidate: RowCandidate,
): Promise<RecommendationItem[]> {
  const response = await tmdb<{
    results?: RawItem[];
  }>(`/discover/${type}`, {
    language: "en-US",
    include_adult: "false",
    sort_by: "popularity.desc",
    "vote_count.gte": "15",
    page: "1",
    ...candidate.params,
  });

  return (response?.results ?? [])
    .map((item) => normalizeItem(item, type))
    .filter(
      (item): item is RecommendationItem =>
        item !== null,
    );
}

/* =========================================================
   RANKING AND HOMEPAGE COMPOSITION
   ========================================================= */

function qualityScore(item: RecommendationItem): number {
  const rating = clamp(item.vote_average ?? 0, 0, 10);
  const votes = Math.max(0, item.vote_count ?? 0);
  const popularity = Math.max(0, item.popularity ?? 0);

  return (
    rating * 1.15 +
    Math.log10(votes + 1) * 1.0 +
    Math.log10(popularity + 1) * 0.65
  );
}

function buildRecommendationRanks(
  recommendations: RecommendationItem[],
): Map<string, number> {
  const ranks = new Map<string, number>();

  recommendations.forEach((item, index) => {
    ranks.set(
      `${item.mediaType}:${item.id}`,
      index,
    );
  });

  return ranks;
}

function rankCandidateItems(
  items: RecommendationItem[],
  candidate: RowCandidate,
  recommendationRanks: Map<string, number>,
  excluded: Set<string>,
  used: Set<string>,
): RecommendationItem[] {
  return items
    .filter((item) => {
      const key = `${item.mediaType}:${item.id}`;

      return (
        !excluded.has(key) &&
        !used.has(key)
      );
    })
    .map((item) => {
      const key = `${item.mediaType}:${item.id}`;
      const learnedRank = recommendationRanks.get(key);

      const learnedScore = learnedRank === undefined
        ? 0
        : Math.max(0, 45 - learnedRank * 1.15);

      const freshnessDate =
        item.release_date ??
        item.first_air_date;

      let freshnessScore = 0;

      if (freshnessDate) {
        const age = Date.now() -
          new Date(freshnessDate).getTime();

        if (Number.isFinite(age) && age >= 0) {
          freshnessScore =
            Math.max(0, 8 - age / 86_400_000 / 45);
        }
      }

      const score =
        qualityScore(item) +
        learnedScore +
        freshnessScore * candidate.specificity;

      return { item, score };
    })
    .sort((a, b) => b.score - a.score)
    .map((entry) => entry.item);
}

function chooseCandidateOrder(
  candidates: RowCandidate[],
): RowCandidate[] {
  const familyCounts = new Map<RowFamily, number>();

  const remaining = [...candidates].sort(
    (a, b) => b.affinity - a.affinity,
  );

  const selected: RowCandidate[] = [];

  while (
    remaining.length > 0 &&
    selected.length < MAX_ROWS
  ) {
    let bestIndex = -1;
    let bestScore = Number.NEGATIVE_INFINITY;

    for (let index = 0; index < remaining.length; index++) {
      const candidate = remaining[index];
      const familyCount =
        familyCounts.get(candidate.family) ?? 0;

      const repetitionPenalty = familyCount * 0.24;
      const score = candidate.affinity /
        (1 + repetitionPenalty);

      if (score > bestScore) {
        bestScore = score;
        bestIndex = index;
      }
    }

    if (bestIndex < 0) break;

    const [chosen] = remaining.splice(bestIndex, 1);

    selected.push(chosen);

    familyCounts.set(
      chosen.family,
      (familyCounts.get(chosen.family) ?? 0) + 1,
    );
  }

  return selected;
}

async function buildHomepageRows(
  type: ContentType,
  candidates: RowCandidate[],
  recommendations: RecommendationItem[],
): Promise<HomepageRow[]> {
  if (candidates.length === 0) return [];

  const recommendationRanks =
    buildRecommendationRanks(recommendations);

  const excluded = getExcludedIds();
  const selectedCandidates =
    chooseCandidateOrder(candidates);

  const resolved: Array<RowCandidate | null> =
    new Array(selectedCandidates.length);

  let resolveIndex = 0;

  const resolveWorker = async () => {
    while (true) {
      const index = resolveIndex++;

      if (index >= selectedCandidates.length) {
        return;
      }

      resolved[index] = await resolveCandidate(
        selectedCandidates[index],
      );
    }
  };

  await Promise.all(
    Array.from(
      {
        length: Math.min(
          MAX_PARALLEL_REQUESTS,
          selectedCandidates.length,
        ),
      },
      () => resolveWorker(),
    ),
  );

  const validCandidates = resolved.filter(
    (candidate): candidate is RowCandidate =>
      candidate !== null,
  );

  const fetched: Array<{
    candidate: RowCandidate;
    items: RecommendationItem[];
  } | null> = new Array(validCandidates.length);

  let fetchIndex = 0;

  const fetchWorker = async () => {
    while (true) {
      const index = fetchIndex++;

      if (index >= validCandidates.length) {
        return;
      }

      const candidate = validCandidates[index];

      fetched[index] = {
        candidate,
        items: await fetchCandidateItems(type, candidate),
      };
    }
  };

  await Promise.all(
    Array.from(
      {
        length: Math.min(
          MAX_PARALLEL_REQUESTS,
          validCandidates.length,
        ),
      },
      () => fetchWorker(),
    ),
  );

  const used = new Set<string>();
  const rows: HomepageRow[] = [];

  for (const result of fetched) {
    if (!result) continue;

    const ranked = rankCandidateItems(
      result.items,
      result.candidate,
      recommendationRanks,
      excluded,
      used,
    );

    const selected = ranked.slice(
      0,
      MAX_ITEMS_PER_ROW,
    );

    if (selected.length < MIN_ITEMS_PER_ROW) {
      continue;
    }

    for (const item of selected) {
      used.add(`${item.mediaType}:${item.id}`);
    }

    rows.push({
      id: result.candidate.id,
      title: result.candidate.title,
      reason: result.candidate.reason,
      items: selected,
      affinity: result.candidate.affinity,
      family: result.candidate.family,
    });
  }

  return rows
    .sort((a, b) => b.affinity - a.affinity)
    .slice(0, MAX_ROWS);
}

/* =========================================================
   GENERATION CACHE AND PUBLIC GENERATOR
   ========================================================= */

function makeGenerationKey(
  type: ContentType,
  profile: TasteProfile | null,
  recommendations: RecommendationItem[],
): string {
  return JSON.stringify({
    type,
    profile: getProfileFingerprint(profile),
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

  if (existing) return existing;

  const job = (async () => {
    const candidates = buildCandidates(
      type,
      profile,
      recommendations,
    );

    const rows = await buildHomepageRows(
      type,
      candidates,
      recommendations,
    );

    if (rows.length > 0) {
      generationCache.set(key, {
        expiresAt: Date.now() + GENERATION_CACHE_TTL,
        rows,
      });
    }

    return rows;
  })();

  generationInFlight.set(key, job);

  try {
    return await job;
  } finally {
    if (generationInFlight.get(key) === job) {
      generationInFlight.delete(key);
    }
  }
}

export function clearHomepageGenerationCache(): void {
  generationCache.clear();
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
  if (!value || typeof value !== "object") {
    return false;
  }

  const entry = value as Partial<SnapshotEntry>;
  const snapshot = entry.snapshot as
    | Partial<HomepageRecommendationSnapshot>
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
      // IndexedDB remains available.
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

  if (existing) return existing;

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

      // Preserve the last good homepage if the recommendation
      // engine temporarily returns nothing.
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

      const rows = await generateHomepageRows(
        type,
        recommendations,
      );

      let hasExplicitFeedback = false;

      try {
        hasExplicitFeedback =
          getAllExplicitFeedback().some(
            (feedback) => feedback.mediaType === type,
          );
      } catch {
        // Feedback is optional.
      }

      let hasWatchlist = false;

      try {
        hasWatchlist = getLocalWatchlist().length > 0;
      } catch {
        // Watchlist is optional.
      }

      const hasUserSignals =
        getExcludedIds().size > 0 ||
        hasWatchlist ||
        profile !== null ||
        hasExplicitFeedback;

      const snapshot: HomepageRecommendationSnapshot = {
        eligible:
          hasUserSignals ||
          Boolean(previous?.snapshot.eligible),

        forYou:
          recommendations.length > 0
            ? recommendations.slice(0, 12)
            : previous?.snapshot.forYou ?? [],

        rows:
          rows.length > 0
            ? rows
            : previous?.snapshot.rows ?? [],
      };

      await publishSnapshot(type, snapshot);
    } catch (error) {
      console.error(
        "[RyuFlixx] Homepage recommendation refresh failed:",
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
