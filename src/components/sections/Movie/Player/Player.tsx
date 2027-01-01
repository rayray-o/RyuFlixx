
"use client";

import { siteConfig } from "@/config/site";
import { mutateMovieTitle } from "@/utils/movies";
import { getMoviePlayers } from "@/utils/players";
import { useDocumentTitle } from "@mantine/hooks";
import { parseAsInteger, useQueryState } from "nuqs";
import { useRef } from "react";
import type { MovieDetails } from "tmdb-ts/dist/types/movies";
import { usePlayerEvents } from "@/hooks/usePlayerEvents";
import WatchPlayer from "@/components/WatchPlayer";

interface MoviePlayerProps {
  movie: MovieDetails;
  startAt?: number;
}

const MoviePlayer: React.FC<MoviePlayerProps> = ({
  movie,
  startAt = 0,
}) => {
  const players = getMoviePlayers(movie.id, startAt);
  const title = mutateMovieTitle(movie);

  const [selectedSource, setSelectedSource] = useQueryState<number>(
    "src",
    parseAsInteger.withDefault(0),
  );

  const playerFrameRef = useRef<HTMLIFrameElement | null>(null);

  const {
    getCurrentTime,
    flushProgress,
  } = usePlayerEvents({
    saveHistory: true,
    playerFrameRef,
    metadata: {
      mediaId: movie.id,
      mediaType: "movie",
      title,
      backdrop_path: movie.backdrop_path ?? "",
      poster_path: movie.poster_path ?? undefined,
      release_date: movie.release_date ?? "",
      vote_average: movie.vote_average ?? 0,
      expectedDuration:
        movie.runtime && movie.runtime > 0
          ? movie.runtime * 60
          : undefined,
    },
  });

  useDocumentTitle(`Play ${title} | ${siteConfig.name}`);

  const safeSelectedSource = players.length > 0
    ? Math.min(
        Math.max(selectedSource, 0),
        players.length - 1,
      )
    : 0;

  const posterUrl = movie.poster_path
    ? `https://image.tmdb.org/t/p/w500${movie.poster_path}`
    : undefined;

  const backdropUrl = movie.backdrop_path
    ? `https://image.tmdb.org/t/p/original${movie.backdrop_path}`
    : posterUrl;

  const year = movie.release_date
    ? movie.release_date.slice(0, 4)
    : "";

  return (
    <WatchPlayer
      title={title}
      subtitle={year ? `MOVIE · ${year}` : "MOVIE"}
      posterUrl={posterUrl}
      backdropUrl={backdropUrl}
      backHref={`/movie/${movie.id}`}
      servers={players}
      selectedServer={safeSelectedSource}
      onServerChange={setSelectedSource}
      getCurrentTime={getCurrentTime}
      flushProgress={flushProgress}
      iframeRef={playerFrameRef}
      serverMemoryKey={`movie:${movie.id}`}
      resumeAt={startAt}
    />
  );
};

MoviePlayer.displayName = "MoviePlayer";

export default MoviePlayer;
