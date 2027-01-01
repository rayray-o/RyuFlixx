
"use client";

import Link from "next/link";
import {
  List,
  Next,
  Prev,
} from "@/utils/icons";
import type { TvShowPlayerProps } from "./Player";

interface TvShowPlayerHeaderProps
  extends Omit<
    TvShowPlayerProps,
    "episodes" | "tv" | "startAt"
  > {
  selectedSource: number;
  onOpenEpisode: () => void;
}

const TvShowPlayerHeader: React.FC<
  TvShowPlayerHeaderProps
> = ({
  id,
  selectedSource,
  nextEpisodeNumber,
  nextEpisodeSeason,
  prevEpisodeNumber,
  prevEpisodeSeason,
  onOpenEpisode,
}) => {
  const hasPrevious =
    Boolean(prevEpisodeNumber && prevEpisodeSeason);

  const hasNext =
    Boolean(nextEpisodeNumber && nextEpisodeSeason);

  const previousHref = hasPrevious
    ? `/tv/${id}/${prevEpisodeSeason}/${prevEpisodeNumber}/player?src=${selectedSource}`
    : undefined;

  const nextHref = hasNext
    ? `/tv/${id}/${nextEpisodeSeason}/${nextEpisodeNumber}/player?src=${selectedSource}`
    : undefined;

  const buttonClass = [
    "flex h-10 min-w-10 items-center justify-center gap-1.5",
    "rounded-full border border-white/15",
    "bg-white/[0.075] px-3 text-white/80",
    "backdrop-blur-2xl shadow-lg",
    "transition-all duration-200",
    "hover:border-white/30 hover:bg-white/[0.15] hover:text-white",
    "active:scale-95",
    "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/40",
  ].join(" ");

  const disabledClass = "opacity-25 pointer-events-none";

  return (
    <div
      className={[
        "pointer-events-auto absolute left-1/2",
        "top-[calc(env(safe-area-inset-top)+72px)]",
        "z-10 flex -translate-x-1/2 items-center gap-2",
        "whitespace-nowrap",
      ].join(" ")}
    >
      {previousHref ? (
        <Link
          href={previousHref}
          aria-label="Previous episode"
          title="Previous episode"
          className={buttonClass}
        >
          <Prev size={17} />
        </Link>
      ) : (
        <div
          aria-disabled="true"
          className={`${buttonClass} ${disabledClass}`}
        >
          <Prev size={17} />
        </div>
      )}

      <button
        type="button"
        onClick={onOpenEpisode}
        className={`${buttonClass} !px-4`}
      >
        <List size={17} />
        <span className="text-[11px] font-semibold">
          Episodes
        </span>
      </button>

      {nextHref ? (
        <Link
          href={nextHref}
          aria-label="Next episode"
          title="Next episode"
          className={buttonClass}
        >
          <Next size={17} />
        </Link>
      ) : (
        <div
          aria-disabled="true"
          className={`${buttonClass} ${disabledClass}`}
        >
          <Next size={17} />
        </div>
      )}
    </div>
  );
};

export default TvShowPlayerHeader;
