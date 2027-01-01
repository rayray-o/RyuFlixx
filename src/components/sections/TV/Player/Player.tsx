
"use client";

import { siteConfig } from "@/config/site";
import { getTvShowPlayers } from "@/utils/players";
import { setTvContinuation } from "@/utils/localStorage";
import {
  useDisclosure,
  useDocumentTitle,
} from "@mantine/hooks";
import dynamic from "next/dynamic";
import {
  memo,
  useCallback,
  useEffect,
  useRef,
} from "react";
import type { Episode, TvShowDetails } from "tmdb-ts";
import { usePlayerEvents } from "@/hooks/usePlayerEvents";
import WatchPlayer from "@/components/WatchPlayer";
import { useRouter } from "next/navigation";
import { parseAsInteger, useQueryState } from "nuqs";

const TvShowPlayerHeader = dynamic(
  () => import("./Header"),
);

const TvShowPlayerEpisodeSelection = dynamic(
  () => import("./EpisodeSelection"),
);

export interface TvShowPlayerProps {
  tv: TvShowDetails;
  id: number;
  seriesName: string;
  seasonName: string;
  episode: Episode;
  episodes: Episode[];
  nextEpisodeNumber: number | null;
  nextEpisodeSeason: number | null;
  prevEpisodeNumber: number | null;
  prevEpisodeSeason: number | null;
  startAt?: number;
  nextSeasonLoading?: boolean;
  nextEpisode?: Episode | null;
}

const TvShowPlayer: React.FC<TvShowPlayerProps> = ({
  tv,
  id,
  episode,
  episodes,
  startAt = 0,
  nextEpisode,
  ...props
}) => {
  const router = useRouter();

  const [episodeOpened, episodeHandlers] = useDisclosure(false);

  const [selectedSource, setSelectedSource] = useQueryState<number>(
    "src",
    parseAsInteger.withDefault(0),
  );

  const playerFrameRef = useRef<HTMLIFrameElement | null>(null);
  const transitioningRef = useRef(false);

  useEffect(() => {
    setTvContinuation({
      mediaId: id,
      season: episode.season_number,
      episode: episode.episode_number,
    });
  }, [
    id,
    episode.season_number,
    episode.episode_number,
  ]);

  const players = getTvShowPlayers(
    id,
    episode.season_number,
    episode.episode_number,
    startAt,
  );

  const {
    getCurrentTime,
    flushProgress,
  } = usePlayerEvents({
    saveHistory: true,
    playerFrameRef,
    metadata: {
      mediaId: id,
      mediaType: "tv",
      title: tv.name,
      backdrop_path: tv.backdrop_path ?? "",
      poster_path: tv.poster_path ?? undefined,
      release_date: tv.first_air_date ?? "",
      vote_average: tv.vote_average ?? 0,
      season: episode.season_number,
      episode: episode.episode_number,
      expectedDuration:
        episode.runtime && episode.runtime > 0
          ? episode.runtime * 60
          : undefined,
    },

    onEnded: useCallback(() => {
      if (transitioningRef.current) return;

      if (!nextEpisode) {
        setTvContinuation({
          mediaId: id,
          season: episode.season_number,
          episode: episode.episode_number,
        });
        return;
      }

      transitioningRef.current = true;

      setTvContinuation({
        mediaId: id,
        season: nextEpisode.season_number,
        episode: nextEpisode.episode_number,
      });

      router.push(
        `/tv/${id}/${nextEpisode.season_number}/${nextEpisode.episode_number}/player?src=${selectedSource}`,
      );
    }, [
      id,
      episode,
      nextEpisode,
      router,
      selectedSource,
    ]),
  });

  useDocumentTitle(
    `Play ${props.seriesName} - ${props.seasonName} - ${episode.name} | ${siteConfig.name}`,
  );

  const safeSelectedSource = players.length > 0
    ? Math.min(
        Math.max(selectedSource, 0),
        players.length - 1,
      )
    : 0;

  const posterUrl = tv.poster_path
    ? `https://image.tmdb.org/t/p/w500${tv.poster_path}`
    : undefined;

  const backdropUrl = tv.backdrop_path
    ? `https://image.tmdb.org/t/p/original${tv.backdrop_path}`
    : posterUrl;

  const episodeTitle =
    `${props.seriesName} — ${props.seasonName} — ${episode.name}`;

  const episodeSubtitle =
    `SEASON ${String(episode.season_number).padStart(2, "0")} · EPISODE ${String(episode.episode_number).padStart(2, "0")}`;

  const episodeControls = (
    <TvShowPlayerHeader
      id={id}
      seriesName={props.seriesName}
      seasonName={props.seasonName}
      episode={episode}
      selectedSource={safeSelectedSource}
      nextEpisodeNumber={props.nextEpisodeNumber}
      nextEpisodeSeason={props.nextEpisodeSeason}
      prevEpisodeNumber={props.prevEpisodeNumber}
      prevEpisodeSeason={props.prevEpisodeSeason}
      onOpenEpisode={episodeHandlers.open}
    />
  );

  return (
    <>
      <WatchPlayer
        title={episodeTitle}
        subtitle={episodeSubtitle}
        posterUrl={posterUrl}
        backdropUrl={backdropUrl}
        backHref={`/tv/${id}`}
        topOverlay={episodeControls}
        servers={players}
        selectedServer={safeSelectedSource}
        onServerChange={setSelectedSource}
        getCurrentTime={getCurrentTime}
        flushProgress={flushProgress}
        iframeRef={playerFrameRef}
        serverMemoryKey={`tv:${id}:s${episode.season_number}:e${episode.episode_number}`}
        serverFallbackMemoryKey={`tv:${id}`}
        resumeAt={startAt}
      />

      <TvShowPlayerEpisodeSelection
        id={id}
        opened={episodeOpened}
        onClose={episodeHandlers.close}
        episodes={episodes}
        currentSeason={episode.season_number}
        totalSeasons={tv.number_of_seasons ?? 1}
      />
    </>
  );
};

export default memo(TvShowPlayer);
