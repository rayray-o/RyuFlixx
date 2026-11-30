
"use client";

import CinematicMediaCard from "@/components/sections/Home/CinematicMediaCard";
import SectionTitle from "@/components/ui/other/SectionTitle";
import Carousel from "@/components/ui/wrapper/Carousel";
import { siteConfig } from "@/config/site";
import type { ContentType } from "@/types";
import type { HomepageRow } from "@/utils/personalization/homepage-recommendation-service";
import {
  refreshHomepageRecommendations,
  subscribeHomepageRecommendations,
} from "@/utils/personalization/homepage-recommendation-service";
import { PROFILE_UPDATED_EVENT } from "@/utils/profiles";
import { Skeleton } from "@heroui/react";
import type { Movie, TV } from "tmdb-ts/dist/types";
import { useEffect, useState } from "react";

interface GeneratedRowsProps {
  type: ContentType;
}

type Media = Movie | TV;

type BaselineRow = {
  id: string;
  title: string;
  items: Media[];
};

type QueryEntry = {
  name: string;
  query: () => Promise<{ results?: Media[] }>;
};

type BaselineCacheEntry = {
  expiresAt: number;
  rows: BaselineRow[];
  complete: boolean;
};

const BASELINE_TTL = 30 * 60 * 1000;
const BASELINE_REQUEST_TIMEOUT = 9000;

const baselineCache = new Map<
  ContentType,
  BaselineCacheEntry
>();

const baselineInFlight = new Map<
  ContentType,
  Promise<BaselineRow[]>
>();

const baselineListeners = new Map<
  ContentType,
  Set<(entry: BaselineCacheEntry) => void>
>();

function publishBaseline(
  type: ContentType,
  rows: BaselineRow[],
  complete: boolean,
): void {
  const entry: BaselineCacheEntry = {
    expiresAt: Date.now() + BASELINE_TTL,
    rows,
    complete,
  };

  baselineCache.set(type, entry);

  baselineListeners.get(type)?.forEach((listener) => {
    try {
      listener(entry);
    } catch {
      // A subscriber must not interrupt other subscribers.
    }
  });
}

function subscribeBaseline(
  type: ContentType,
  listener: (entry: BaselineCacheEntry) => void,
): () => void {
  let listeners = baselineListeners.get(type);

  if (!listeners) {
    listeners = new Set();
    baselineListeners.set(type, listeners);
  }

  listeners.add(listener);

  const cached = baselineCache.get(type);

  if (cached) {
    listener(cached);
  }

  return () => {
    listeners?.delete(listener);

    if (listeners?.size === 0) {
      baselineListeners.delete(type);
    }
  };
}

function withTimeout<T>(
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

async function loadBaselineRows(
  type: ContentType,
): Promise<BaselineRow[]> {
  const cached = baselineCache.get(type);

  if (
    cached &&
    cached.expiresAt > Date.now() &&
    cached.complete
  ) {
    return cached.rows;
  }

  const existing = baselineInFlight.get(type);

  if (existing) return existing;

  const job = (async () => {
    const source =
      type === "movie"
        ? siteConfig.queryLists.movies
        : siteConfig.queryLists.tvShows;

    const entries = source as unknown as QueryEntry[];

    /*
     * Keep already loaded rows while refreshing stale data.
     * Their original positions are preserved.
     */
    const rowsByIndex: Array<BaselineRow | null> =
      entries.map((entry, index) => {
        const existingRow = cached?.rows.find(
          (row) => row.id === `baseline-${type}-${index}`,
        );

        return existingRow ?? null;
      });

    const getVisibleRows = () =>
      rowsByIndex.filter(
        (row): row is BaselineRow => row !== null,
      );

    const tasks = entries.map(
      async (entry, index) => {
        try {
          const response = await withTimeout(
            entry.query(),
            BASELINE_REQUEST_TIMEOUT,
          );

          const results = Array.isArray(response?.results)
            ? response.results
            : [];

          if (results.length >= 4) {
            rowsByIndex[index] = {
              id: `baseline-${type}-${index}`,
              title: entry.name,
              items: results,
            };
          } else {
            rowsByIndex[index] = null;
          }
        } catch {
          rowsByIndex[index] = null;
        }

        /*
         * Publish after each query settles. A slow query
         * no longer holds back unrelated shelves.
         */
        publishBaseline(
          type,
          getVisibleRows(),
          false,
        );
      },
    );

    await Promise.all(tasks);

    const finalRows = getVisibleRows();

    publishBaseline(
      type,
      finalRows,
      true,
    );

    return finalRows;
  })();

  baselineInFlight.set(type, job);

  try {
    return await job;
  } finally {
    if (baselineInFlight.get(type) === job) {
      baselineInFlight.delete(type);
    }
  }
}

const GeneratedRows: React.FC<GeneratedRowsProps> = ({ type }) => {
  const [rows, setRows] = useState<HomepageRow[]>([]);
  const [baselineRows, setBaselineRows] = useState<BaselineRow[]>([]);
  const [baselineLoaded, setBaselineLoaded] = useState(false);

  useEffect(() => {
    let active = true;

    setRows([]);
    setBaselineRows([]);
    setBaselineLoaded(false);

    const cached = baselineCache.get(type);

    if (cached) {
      setBaselineRows(cached.rows);
      setBaselineLoaded(cached.complete);
    }

    const unsubscribeBaseline = subscribeBaseline(
      type,
      (entry) => {
        if (!active) return;

        setBaselineRows(entry.rows);
        setBaselineLoaded(entry.complete);
      },
    );

    void loadBaselineRows(type).then((result) => {
      if (!active) return;

      setBaselineRows(result);
      setBaselineLoaded(true);
    });

    const unsubscribeRecommendations =
      subscribeHomepageRecommendations(
        type,
        (snapshot) => {
          if (!active) return;
          setRows(snapshot.rows);
        },
      );

    const refresh = () => {
      void refreshHomepageRecommendations(type);
    };

    const onStorage = (event: StorageEvent) => {
      if (
        event.key === null ||
        event.key === "ryuflix_taste_profile" ||
        event.key === "ryuflix_active_profile_v1" ||
        event.key === "ryuflix_watch_history_v1" ||
        event.key === "ryuflix_watchlist_v1"
      ) {
        refresh();
      }
    };

    window.addEventListener(PROFILE_UPDATED_EVENT, refresh);
    window.addEventListener("storage", onStorage);
    window.addEventListener("ryuflix-history-updated", refresh);
    window.addEventListener("ryuflix-watchlist-updated", refresh);

    return () => {
      active = false;

      unsubscribeBaseline();
      unsubscribeRecommendations();

      window.removeEventListener(PROFILE_UPDATED_EVENT, refresh);
      window.removeEventListener("storage", onStorage);
      window.removeEventListener("ryuflix-history-updated", refresh);
      window.removeEventListener("ryuflix-watchlist-updated", refresh);
    };
  }, [type]);

  const showBaselineSkeleton =
    !baselineLoaded && baselineRows.length === 0;

  return (
    <>
      {rows.map((row) => (
        <section
          key={row.id}
          id={`generated-${row.id}`}
          className="relative py-5 md:py-7 lg:py-9"
        >
          <div className="mb-4 px-5 md:px-10 lg:px-14 2xl:px-20">
            <SectionTitle>{row.title}</SectionTitle>
          </div>

          <div className="overflow-hidden pl-5 md:pl-10 lg:pl-14 2xl:pl-20">
            <Carousel
              classNames={{
                wrapper: "justify-start",
                container: "gap-0",
              }}
            >
              {row.items.map((item) => (
                <div
                  key={`${item.mediaType}-${item.id}`}
                  className="embla__slide flex min-h-fit max-w-fit items-center px-1 py-2"
                >
                  <CinematicMediaCard media={item} />
                </div>
              ))}
            </Carousel>
          </div>
        </section>
      ))}

      {showBaselineSkeleton &&
        [0, 1, 2].map((section) => (
          <section
            key={`${type}-baseline-skeleton-${section}`}
            className="relative py-5 md:py-7 lg:py-9"
          >
            <div className="mb-4 px-5 md:px-10 lg:px-14 2xl:px-20">
              <Skeleton className="h-7 w-44 rounded-full" />
            </div>

            <div className="overflow-hidden pl-5 md:pl-10 lg:pl-14 2xl:pl-20">
              <div className="flex gap-3 overflow-hidden pb-3 md:gap-4 lg:gap-5">
                {Array.from({ length: 4 }).map((_, index) => (
                  <Skeleton
                    key={index}
                    className="aspect-[16/10] w-[185px] shrink-0 rounded-xl sm:w-[210px] lg:w-[270px] xl:w-[310px] 2xl:w-[350px]"
                  />
                ))}
              </div>
            </div>
          </section>
        ))}

      {baselineRows.map((row) => (
        <section
          key={row.id}
          id={row.id}
          className="relative py-5 md:py-7 lg:py-9"
        >
          <div className="mb-4 px-5 md:px-10 lg:px-14 2xl:px-20">
            <SectionTitle>{row.title}</SectionTitle>
          </div>

          <div className="overflow-hidden pl-5 md:pl-10 lg:pl-14 2xl:pl-20">
            <Carousel
              classNames={{
                wrapper: "justify-start",
                container: "gap-0",
              }}
            >
              {row.items.map((item) => (
                <div
                  key={`${type}-${item.id}`}
                  className="embla__slide flex min-h-fit max-w-fit items-center px-1 py-2"
                >
                  <CinematicMediaCard media={item} />
                </div>
              ))}
            </Carousel>
          </div>
        </section>
      ))}
    </>
  );
};

export default GeneratedRows;
