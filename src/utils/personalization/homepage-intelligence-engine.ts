
"use client";

import { env } from "@/utils/env";
import type { ContentType } from "@/types";
import { getWatchHistory, getLocalWatchlist } from "@/utils/localStorage";
import type { RecommendationItem } from "@/utils/personalization/recommendation-engine";
import type { TasteProfile } from "@/utils/personalization/taste-engine";

const BASE_URL = "https://api.themoviedb.org/3";
const REQUEST_TIMEOUT = 5000;
const MAX_CANDIDATES = 7;
const MAX_ROWS = 5;
const ROW_SIZE = 18;

type RawItem = Record<string, unknown>;

type Candidate = {
  id: string;
  title: string;
  reason: string;
  affinity: number;
  params: Record<string, string>;
};

export type AdvancedHomepageRow = {
  id: string;
  title: string;
  reason: string;
  items: RecommendationItem[];
  affinity: number;
  family: "discovery";
};

function normalize(value: string): string {
  return value.toLowerCase().trim().replace(/&/g, "and");
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function getSignals(
  values: Record<string, number> | undefined,
  limit: number,
): Array<{ name: string; score: number }> {
  return Object.entries(values ?? {})
    .filter(([name, score]) =>
      name.trim().length > 0 &&
      Number.isFinite(score) &&
      score > 0
    )
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([name, score]) => ({ name, score }));
}

function getExcludedIds(): Set<string> {
  const excluded = new Set<string>();

  try {
    for (const item of getWatchHistory()) {
      excluded.add(`${item.type}:${item.media_id}`);
    }
  } catch {}

  try {
    for (const item of getLocalWatchlist()) {
      excluded.add(`${item.type}:${item.id}`);
    }
  } catch {}

  return excluded;
}

async function request<T>(path: string): Promise<T | null> {
  if (!env.NEXT_PUBLIC_TMDB_ACCESS_TOKEN) return null;

  const controller = new AbortController();
  const timeout = window.setTimeout(
    () => controller.abort(),
    REQUEST_TIMEOUT,
  );

  try {
    const response = await fetch(`${BASE_URL}${path}`, {
      method: "GET",
      cache: "force-cache",
      signal: controller.signal,
      headers: {
        Authorization: `Bearer ${env.NEXT_PUBLIC_TMDB_ACCESS_TOKEN}`,
        accept: "application/json",
      },
    });

    if (!response.ok) return null;
    return await response.json() as T;
  } catch {
    return null;
  } finally {
    window.clearTimeout(timeout);
  }
}

async function resolveKeyword(name: string): Promise<number | null> {
  const params = new URLSearchParams({ query: name, page: "1" });
  const response = await request<{ results?: RawItem[] }>(
    `/search/keyword?${params}`,
  );

  const match = (response?.results ?? []).find((item) =>
    typeof item.name === "string" &&
    normalize(item.name) === normalize(name) &&
    typeof item.id === "number"
  );

  return typeof match?.id === "number" ? match.id : null;
}

async function resolvePerson(name: string): Promise<number | null> {
  const params = new URLSearchParams({ query: name, page: "1" });
  const response = await request<{ results?: RawItem[] }>(
    `/search/person?${params}`,
  );

  const match = (response?.results ?? []).find((item) =>
    typeof item.name === "string" &&
    normalize(item.name) === normalize(name) &&
    typeof item.id === "number"
  );

  return typeof match?.id === "number" ? match.id : null;
}

function makeCandidates(
  profile: TasteProfile,
  type: ContentType,
): Candidate[] {
  const candidates: Candidate[] = [];
  const preferences = profile.preferences;

  const keywords = getSignals(preferences.keywords, 3);
  const directors = getSignals(preferences.directors, 2);
  const actors = getSignals(preferences.actors, 2);
  const genres = getSignals(preferences.genres, 2);
  const eras = getSignals(preferences.eras, 1);

  for (const keyword of keywords) {
    candidates.push({
      id: `theme-${normalize(keyword.name).replace(/\s+/g, "-")}`,
      title: `More stories involving ${keyword.name}`,
      reason: `This theme appears in titles that have shaped your taste.`,
      affinity: keyword.score * 1.15,
      params: {},
    });
  }

  for (const director of directors) {
    candidates.push({
      id: `filmmaker-${normalize(director.name).replace(/\s+/g, "-")}`,
      title: `More from ${director.name}`,
      reason: `Selected from your interest in this filmmaker.`,
      affinity: director.score * 1.1,
      params: {},
    });
  }

  for (const actor of actors) {
    candidates.push({
      id: `performer-${normalize(actor.name).replace(/\s+/g, "-")}`,
      title: `Featuring ${actor.name}`,
      reason: `Based on your viewing interest in this performer.`,
      affinity: actor.score,
      params: {},
    });
  }

  for (const era of eras) {
    const ranges: Record<string, [string, string]> = {
      "2020s": ["2020-01-01", "2029-12-31"],
      "2010s": ["2010-01-01", "2019-12-31"],
      "2000s": ["2000-01-01", "2009-12-31"],
      "1990s": ["1990-01-01", "1999-12-31"],
      "1980s": ["1980-01-01", "1989-12-31"],
      "1970s": ["1970-01-01", "1979-12-31"],
    };

    const range = ranges[era.name];

    if (range) {
      const prefix = type === "movie"
        ? "primary_release_date"
        : "first_air_date";

      candidates.push({
        id: `era-${normalize(era.name)}`,
        title: `More from the ${era.name}`,
        reason: `Your viewing history shows an interest in this era.`,
        affinity: era.score * 0.85,
        params: {
          [`${prefix}.gte`]: range[0],
          [`${prefix}.lte`]: range[1],
        },
      });
    }
  }

  if (genres.length > 0) {
    const currentYear = new Date().getFullYear();
    const prefix = type === "movie"
      ? "primary_release_date"
      : "first_air_date";

    candidates.push({
      id: "fresh-matching-taste",
      title: "New releases in your kind of stories",
      reason: `Recent releases selected around genres you frequently watch.`,
      affinity: genres[0].score * 0.95,
      params: {
        [`${prefix}.gte`]: `${currentYear - 1}-01-01`,
        with_genres: String(
          getGenreId(genres[0].name, type) ?? "",
        ),
      },
    });
  }

  return candidates
    .filter((candidate) =>
      Number.isFinite(candidate.affinity) &&
      candidate.affinity > 0
    )
    .sort((a, b) => b.affinity - a.affinity)
    .slice(0, MAX_CANDIDATES);
}

function getGenreId(name: string, type: ContentType): number | null {
  const movieGenres: Record<string, number> = {
    action: 28, adventure: 12, animation: 16, comedy: 35,
    crime: 80, documentary: 99, drama: 18, family: 10751,
    fantasy: 14, history: 36, horror: 27, music: 10402,
    mystery: 9648, romance: 10749, "science fiction": 878,
    thriller: 53, war: 10752, western: 37,
  };

  const tvGenres: Record<string, number> = {
    action: 10759, adventure: 10759, animation: 16,
    comedy: 35, crime: 80, documentary: 99, drama: 18,
    family: 10751, fantasy: 10765, history: 10768,
    horror: 9648, music: 10463, mystery: 9648,
    romance: 18, "science fiction": 10765,
    thriller: 9648, war: 10768,
  };

  const map = type === "movie" ? movieGenres : tvGenres;
  return map[normalize(name)] ?? null;
}

function toRecommendationItem(
  raw: RawItem,
  type: ContentType,
): RecommendationItem | null {
  const id = Number(raw.id);
  if (!Number.isFinite(id) || id <= 0) return null;

  return {
    id,
    mediaType: type,
    title: typeof raw.title === "string" ? raw.title : undefined,
    name: typeof raw.name === "string" ? raw.name : undefined,
    poster_path: typeof raw.poster_path === "string" ? raw.poster_path : null,
    backdrop_path: typeof raw.backdrop_path === "string" ? raw.backdrop_path : null,
    vote_average: Number(raw.vote_average) || 0,
    vote_count: Number(raw.vote_count) || 0,
    popularity: Number(raw.popularity) || 0,
    release_date: typeof raw.release_date === "string" ? raw.release_date : undefined,
    first_air_date: typeof raw.first_air_date === "string" ? raw.first_air_date : undefined,
    genre_ids: Array.isArray(raw.genre_ids)
      ? raw.genre_ids.filter((value): value is number => typeof value === "number")
      : [],
    overview: typeof raw.overview === "string" ? raw.overview : undefined,
    original_language:
      typeof raw.original_language === "string"
        ? raw.original_language
        : undefined,
  };
}

function qualityScore(item: RecommendationItem): number {
  return (
    clamp(item.vote_average ?? 0, 0, 10) * 1.2 +
    Math.log10((item.vote_count ?? 0) + 1) * 1.1 +
    Math.log10((item.popularity ?? 0) + 1) * 0.8
  );
}

async function fetchCandidate(
  type: ContentType,
  candidate: Candidate,
): Promise<RecommendationItem[]> {
  const params = new URLSearchParams({
    include_adult: "false",
    sort_by: "popularity.desc",
    "vote_count.gte": "15",
    page: "1",
    ...candidate.params,
  });

  const response = await request<{ results?: RawItem[] }>(
    `/discover/${type}?${params}`,
  );

  return (response?.results ?? [])
    .map((item) => toRecommendationItem(item, type))
    .filter((item): item is RecommendationItem => item !== null);
}

async function resolveCandidate(
  candidate: Candidate,
): Promise<Candidate | null> {
  if (candidate.id.startsWith("theme-")) {
    const name = candidate.title.replace("More stories involving ", "");
    const id = await resolveKeyword(name);
    if (!id) return null;
    return { ...candidate, params: { with_keywords: String(id) } };
  }

  if (candidate.id.startsWith("filmmaker-")) {
    const name = candidate.title.replace("More from ", "");
    const id = await resolvePerson(name);
    if (!id) return null;
    return { ...candidate, params: { with_crew: String(id) } };
  }

  if (candidate.id.startsWith("performer-")) {
    const name = candidate.title.replace("Featuring ", "");
    const id = await resolvePerson(name);
    if (!id) return null;
    return { ...candidate, params: { with_people: String(id) } };
  }

  return candidate;
}

export async function generateAdvancedHomepageRows(
  type: ContentType,
  profile: TasteProfile | null,
  recommendations: RecommendationItem[],
): Promise<AdvancedHomepageRow[]> {
  if (!profile || profile.confidence < 5) return [];

  const candidates = makeCandidates(profile, type);
  if (candidates.length === 0) return [];

  const resolved = await Promise.all(
    candidates.map(resolveCandidate),
  );

  const validCandidates = resolved.filter(
    (candidate): candidate is Candidate => candidate !== null,
  );

  const excluded = getExcludedIds();
  const recommendationRanks = new Map(
    recommendations.map((item, index) => [
      `${item.mediaType}:${item.id}`,
      index,
    ]),
  );

  const used = new Set<string>();
  const rows: AdvancedHomepageRow[] = [];

  let nextIndex = 0;

  const worker = async () => {
    while (nextIndex < validCandidates.length) {
      const candidate = validCandidates[nextIndex++];
      const items = await fetchCandidate(type, candidate);

      const ranked = items
        .filter((item) =>
          !excluded.has(`${item.mediaType}:${item.id}`)
        )
        .map((item) => {
          const key = `${item.mediaType}:${item.id}`;
          const learnedRank = recommendationRanks.get(key);
          const learnedScore = learnedRank === undefined
            ? 0
            : Math.max(0, 60 - learnedRank * 1.5);

          return {
            item,
            score: learnedScore + qualityScore(item),
          };
        })
        .sort((a, b) => b.score - a.score);

      const selected: RecommendationItem[] = [];

      for (const entry of ranked) {
        const key = `${entry.item.mediaType}:${entry.item.id}`;
        if (used.has(key)) continue;

        selected.push(entry.item);
        if (selected.length >= ROW_SIZE) break;
      }

      if (selected.length < 4) continue;

      for (const item of selected) {
        used.add(`${item.mediaType}:${item.id}`);
      }

      rows.push({
        id: candidate.id,
        title: candidate.title,
        reason: candidate.reason,
        items: selected,
        affinity: candidate.affinity,
        family: "discovery",
      });
    }
  };

  await Promise.all(
    Array.from(
      { length: Math.min(3, validCandidates.length) },
      () => worker(),
    ),
  );

  return rows
    .sort((a, b) => b.affinity - a.affinity)
    .slice(0, MAX_ROWS);
}
