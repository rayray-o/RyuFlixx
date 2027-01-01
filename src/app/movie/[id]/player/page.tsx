
"use client";

import { tmdb } from "@/api/tmdb";
import {
  getMovieLastPosition,
  getWatchHistory,
} from "@/utils/localStorage";
import MoviePlayer from "@/components/sections/Movie/Player/Player";
import type { Params } from "@/types";
import type { MovieDetails } from "tmdb-ts/dist/types/movies";
import { isEmpty } from "@/utils/helpers";
import { Button, Spinner } from "@heroui/react";
import { useQuery } from "@tanstack/react-query";
import { use, useMemo } from "react";
import { notFound } from "next/navigation";

const MOVIE_REQUEST_TIMEOUT = 15_000;

function fetchMovieWithTimeout(id: number): Promise<MovieDetails> {
  return new Promise<MovieDetails>((resolve, reject) => {
    let settled = false;

    const timer = window.setTimeout(() => {
      if (settled) return;

      settled = true;
      reject(
        new Error(
          "Movie information is taking too long to load. Please try again.",
        ),
      );
    }, MOVIE_REQUEST_TIMEOUT);

    tmdb.movies.details(id).then(
      (movie) => {
        if (settled) return;

        settled = true;
        window.clearTimeout(timer);
        resolve(movie as MovieDetails);
      },
      (error: unknown) => {
        if (settled) return;

        settled = true;
        window.clearTimeout(timer);
        reject(error);
      },
    );
  });
}

function getSafeStartPosition(
  id: number,
  expectedDuration: number,
): number {
  try {
    const history = getWatchHistory();

    const saved = history.find(
      (entry) => entry.key === `movie-${id}`,
    );

    if (
      saved &&
      expectedDuration > 0 &&
      saved.last_position > 0 &&
      saved.last_position < expectedDuration * 0.95
    ) {
      const durationLooksWrong =
        saved.duration > 0 &&
        (
          saved.duration < expectedDuration * 0.55 ||
          saved.duration > expectedDuration * 1.8
        );

      const falselyCompleted =
        saved.completed ||
        (
          saved.duration > 0 &&
          saved.last_position >= saved.duration
        );

      if (durationLooksWrong || falselyCompleted) {
        return saved.last_position;
      }
    }

    return getMovieLastPosition(id);
  } catch (error) {
    console.warn(
      "RyuFlixx: couldn't restore movie playback position.",
      error,
    );

    return 0;
  }
}

const MoviePlayerPage: React.FC<Params<{ id: string }>> = ({
  params,
}) => {
  const { id: rawId } = use(params);
  const id = Number(rawId);

  const {
    data: movie,
    isPending,
    isFetching,
    error,
    refetch,
  } = useQuery<MovieDetails>({
    queryKey: ["movie-player-detail", id],
    queryFn: () => fetchMovieWithTimeout(id),
    enabled: Number.isInteger(id) && id > 0,
    retry: false,
    staleTime: 5 * 60 * 1000,
    refetchOnWindowFocus: false,
  });

  const startAt = useMemo(() => {
    if (!movie) return null;

    const expectedDuration =
      movie.runtime && movie.runtime > 0
        ? movie.runtime * 60
        : 0;

    return getSafeStartPosition(id, expectedDuration);
  }, [id, movie]);

  if (!Number.isInteger(id) || id <= 0) {
    notFound();
  }

  if (error) {
    return (
      <main className="fixed inset-0 z-[9999] flex items-center justify-center bg-[#030305] px-6 text-white">
        <div className="flex w-full max-w-sm flex-col items-center text-center">
          <div className="mb-5 flex h-14 w-14 items-center justify-center rounded-2xl border border-white/10 bg-white/[0.06]">
            <svg
              viewBox="0 0 24 24"
              fill="none"
              className="h-7 w-7 text-white/75"
              aria-hidden="true"
            >
              <path
                d="M12 8v5m0 3h.01M10.3 3.9 2.8 17a2 2 0 0 0 1.75 3h14.9a2 2 0 0 0 1.75-3l-7.45-13.1a2 2 0 0 0-3.45 0Z"
                stroke="currentColor"
                strokeWidth="1.6"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </div>

          <p className="text-[10px] font-bold tracking-[0.28em] text-white/35">
            RYUFLIX
          </p>

          <h1 className="mt-4 text-xl font-semibold tracking-tight">
            Couldn't load this movie
          </h1>

          <p className="mt-2 max-w-xs text-sm leading-relaxed text-white/45">
            Movie information couldn't be retrieved. Check your connection
            and try again.
          </p>

          <Button
            color="primary"
            isLoading={isFetching}
            onPress={() => void refetch()}
            className="mt-7 min-w-36 rounded-xl font-semibold"
          >
            Try again
          </Button>

          <button
            type="button"
            onClick={() => window.history.back()}
            className="mt-4 px-4 py-2 text-xs font-medium text-white/45 transition-colors hover:text-white"
          >
            Go back
          </button>
        </div>
      </main>
    );
  }

  if (isPending || !movie || startAt === null) {
    return (
      <main className="fixed inset-0 z-[9999] flex items-center justify-center overflow-hidden bg-[#030305]">
        <div className="flex flex-col items-center">
          <div className="mb-7 text-sm font-black tracking-[0.32em] text-white/65">
            RYUFLIX
          </div>

          <Spinner
            size="lg"
            color="primary"
            aria-label="Loading movie information"
          />

          <p className="mt-6 text-xs font-medium tracking-wide text-white/45">
            Preparing your movie…
          </p>
        </div>
      </main>
    );
  }

  if (isEmpty(movie)) {
    notFound();
  }

  return (
    <MoviePlayer
      movie={movie}
      startAt={startAt}
    />
  );
};

export default MoviePlayerPage;
