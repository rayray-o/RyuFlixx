
"use client";

import Link from "next/link";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type {
  PointerEvent as ReactPointerEvent,
  RefObject,
  SyntheticEvent,
} from "react";
import type { PlayersProps } from "@/types";
import {
  findLastServerIndex,
  getLastServer,
  saveLastServer,
} from "@/utils/server-memory";
import styles from "./WatchPlayer.module.css";

interface WatchPlayerProps {
  servers: PlayersProps[];
  selectedServer: number;
  onServerChange: (index: number) => void | Promise<unknown>;
  getCurrentTime?: () => number;
  flushProgress?: () => void | Promise<boolean | void>;
  iframeRef?: RefObject<HTMLIFrameElement | null>;
  title?: string;
  subtitle?: string;
  posterUrl?: string;
  backdropUrl?: string;
  backHref?: string;
  serverMemoryKey: string;
  serverFallbackMemoryKey?: string;
  resumeAt?: number;
}

type ResumeProvider =
  | "vidy"
  | "vidly"
  | "vidrift"
  | "vidbolt"
  | "vidsrc"
  | "videasy"
  | "vidcore"
  | "vidstuck"
  | "2embed"
  | null;

function normalizeResumePosition(
  value: number | null | undefined,
): number {
  if (
    typeof value !== "number" ||
    !Number.isFinite(value) ||
    value <= 0
  ) {
    return 0;
  }

  return Math.floor(Math.min(value, 8 * 60 * 60));
}

function getResumeProvider(source: string): ResumeProvider {
  try {
    const host = new URL(source).hostname.toLowerCase();

    if (host === "vidy.st" || host === "www.vidy.st") return "vidy";

    if (
      host === "vidly.pro" ||
      host === "embed.filmu.in"
    ) {
      return "vidly";
    }

    if (
      host === "embed.vidrift.net" ||
      host === "embed.vidrift.in"
    ) {
      return "vidrift";
    }

    if (host === "vidbolt.xyz") return "vidbolt";

    if (
      [
        "vidsrc.sh",
        "vidsrc2.ru",
        "vidsrc.ir",
        "vidsrcme.ir",
        "vidsrcme.ru",
        "vidsrcme.su",
        "vidsrc-me.ru",
        "vidsrc-me.ir",
        "vidsrc.in",
        "vidsrc.ru",
        "vidsrc.su",
      ].includes(host)
    ) {
      return "vidsrc";
    }

    if (
      host === "player.videasy.ws" ||
      host === "player.videasy.to"
    ) {
      return "videasy";
    }

    if (
      host === "vidcore.org" ||
      host === "vidcore.io"
    ) {
      return "vidcore";
    }

    if (
      host === "vidstuck.cc" ||
      host === "vidstuck.xyz"
    ) {
      return "vidstuck";
    }

    if (
      host === "2embed.cc" ||
      host === "www.2embed.cc"
    ) {
      return "2embed";
    }

    return null;
  } catch {
    return null;
  }
}

function buildResumableSource(
  source: string,
  position: number,
): string {
  try {
    const url = new URL(source);
    const provider = getResumeProvider(source);
    const timestamp = normalizeResumePosition(position);

    url.searchParams.delete("progress");
    url.searchParams.delete("startAt");
    url.searchParams.delete("t");

    if (timestamp <= 0) return url.toString();

    switch (provider) {
      case "vidy":
      case "vidstuck":
        url.searchParams.set("progress", String(timestamp));
        break;

      case "vidly":
        url.searchParams.set("t", String(timestamp));
        break;

      case "vidbolt":
      case "vidsrc":
      case "videasy":
      case "vidcore":
      case "2embed":
        url.searchParams.set("startAt", String(timestamp));
        break;

      case "vidrift":
      default:
        break;
    }

    return url.toString();
  } catch {
    return source;
  }
}

function ArrowLeftIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path
        d="M19 12H5m7 7-7-7 7-7"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function ChevronIcon({ expanded }: { expanded: boolean }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      className={expanded ? styles.chevronExpanded : ""}
    >
      <path
        d="m7 10 5 5 5-5"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function FullscreenIcon({ active }: { active: boolean }) {
  return active ? (
    <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path
        d="M8 3v5H3M16 3v5h5M8 21v-5H3m13 5v-5h5"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  ) : (
    <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path
        d="M8 3H3v5m13-5h5v5M3 16v5h5m13-5v5h-5"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function CheckIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path
        d="m5 12 4.5 4.5L19 7"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

const WatchPlayer: React.FC<WatchPlayerProps> = ({
  servers,
  selectedServer,
  onServerChange,
  getCurrentTime,
  flushProgress,
  iframeRef,
  title = "RyuFlixx",
  subtitle,
  posterUrl,
  backdropUrl,
  backHref,
  serverMemoryKey,
  serverFallbackMemoryKey,
  resumeAt = 0,
}) => {
  const safeIndex = servers.length > 0
    ? Math.min(
        Math.max(
          Number.isFinite(selectedServer) ? selectedServer : 0,
          0,
        ),
        servers.length - 1,
      )
    : 0;

  const currentServer = servers[safeIndex];

  const [loading, setLoading] = useState(true);
  const [connectionSlow, setConnectionSlow] = useState(false);
  const [handoffPosition, setHandoffPosition] = useState<number | null>(null);
  const [switching, setSwitching] = useState(false);
  const [serverMenuOpen, setServerMenuOpen] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);

  const shellRef = useRef<HTMLDivElement | null>(null);
  const serverMenuRef = useRef<HTMLDivElement | null>(null);
  const internalIframeRef = useRef<HTMLIFrameElement | null>(null);

  const restoredMemoryRef = useRef(false);
  const previousServerIndexRef = useRef(safeIndex);
  const switchLockRef = useRef(false);

  const resumeTimersRef = useRef<number[]>([]);
  const loadTimerRef = useRef<number | null>(null);
  const slowTimerRef = useRef<number | null>(null);
  const switchTimerRef = useRef<number | null>(null);

  const initialPosition = normalizeResumePosition(resumeAt);
  const livePosition = normalizeResumePosition(getCurrentTime?.());

  const activeResumePosition = livePosition > 0
    ? livePosition
    : normalizeResumePosition(
        handoffPosition ?? initialPosition,
      );

  const serverSignature = useMemo(
    () =>
      servers
        .map((server) => `${server.title}|${server.source}`)
        .join("||"),
    [servers],
  );

  const setIframeRef = useCallback(
    (element: HTMLIFrameElement | null) => {
      internalIframeRef.current = element;

      if (iframeRef) {
        iframeRef.current = element;
      }
    },
    [iframeRef],
  );

  const clearResumeTimers = useCallback(() => {
    resumeTimersRef.current.forEach((timer) =>
      window.clearTimeout(timer),
    );

    resumeTimersRef.current = [];
  }, []);

  const clearLoadingTimers = useCallback(() => {
    if (loadTimerRef.current !== null) {
      window.clearTimeout(loadTimerRef.current);
      loadTimerRef.current = null;
    }

    if (slowTimerRef.current !== null) {
      window.clearTimeout(slowTimerRef.current);
      slowTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    if (
      fallbackKeyRef.current !== serverMemoryKey
    ) {
      fallbackKeyRef.current = serverMemoryKey;
      restoredMemoryRef.current = false;
      previousServerIndexRef.current = safeIndex;
      setHandoffPosition(null);
    }
  }, [serverMemoryKey, safeIndex]);

  useEffect(() => {
    if (
      restoredMemoryRef.current ||
      !servers.length ||
      !serverMemoryKey
    ) {
      return;
    }

    restoredMemoryRef.current = true;

    const search = new URLSearchParams(window.location.search);

    if (search.has("src")) return;

    let preference = getLastServer(serverMemoryKey);

    if (!preference && serverFallbackMemoryKey) {
      preference = getLastServer(serverFallbackMemoryKey);
    }

    const rememberedIndex = findLastServerIndex(
      servers,
      preference,
    );

    if (
      rememberedIndex === null ||
      rememberedIndex === safeIndex
    ) {
      return;
    }

    onServerChange(rememberedIndex);
  }, [
    serverMemoryKey,
    serverFallbackMemoryKey,
    serverSignature,
    servers,
    safeIndex,
    onServerChange,
  ]);

  useEffect(() => {
    if (!currentServer || !serverMemoryKey) return;

    saveLastServer(serverMemoryKey, currentServer);

    if (serverFallbackMemoryKey) {
      saveLastServer(serverFallbackMemoryKey, currentServer);
    }
  }, [
    currentServer,
    serverMemoryKey,
    serverFallbackMemoryKey,
  ]);

  useEffect(() => {
    const saveCurrentServer = () => {
      if (!currentServer || !serverMemoryKey) return;

      saveLastServer(serverMemoryKey, currentServer);

      if (serverFallbackMemoryKey) {
        saveLastServer(serverFallbackMemoryKey, currentServer);
      }
    };

    const handleVisibility = () => {
      if (document.visibilityState === "hidden") {
        saveCurrentServer();
      }
    };

    window.addEventListener("pagehide", saveCurrentServer);
    document.addEventListener(
      "visibilitychange",
      handleVisibility,
    );

    return () => {
      saveCurrentServer();
      window.removeEventListener("pagehide", saveCurrentServer);
      document.removeEventListener(
        "visibilitychange",
        handleVisibility,
      );
    };
  }, [
    currentServer,
    serverMemoryKey,
    serverFallbackMemoryKey,
  ]);

  useEffect(() => {
    if (previousServerIndexRef.current === safeIndex) return;

    previousServerIndexRef.current = safeIndex;
    switchLockRef.current = false;
    setSwitching(false);

    if (switchTimerRef.current !== null) {
      window.clearTimeout(switchTimerRef.current);
      switchTimerRef.current = null;
    }

    setLoading(true);
    setConnectionSlow(false);
    setServerMenuOpen(false);
    clearResumeTimers();
  }, [safeIndex, clearResumeTimers]);

  const iframeSource = useMemo(() => {
    if (!currentServer) return "";

    return buildResumableSource(
      currentServer.source,
      activeResumePosition,
    );
  }, [
    currentServer?.source,
    activeResumePosition,
  ]);

  useEffect(() => {
    setLoading(true);
    setConnectionSlow(false);
    clearLoadingTimers();
    clearResumeTimers();

    if (!iframeSource) return;

    slowTimerRef.current = window.setTimeout(() => {
      setConnectionSlow(true);
    }, 14_000);

    return () => {
      clearLoadingTimers();
      clearResumeTimers();
    };
  }, [
    iframeSource,
    clearLoadingTimers,
    clearResumeTimers,
  ]);

  const sendVidRiftResume = useCallback(
    (frame: HTMLIFrameElement) => {
      if (
        !currentServer ||
        activeResumePosition <= 0 ||
        getResumeProvider(currentServer.source) !== "vidrift"
      ) {
        return;
      }

      let targetOrigin: string;

      try {
        targetOrigin = new URL(currentServer.source).origin;
      } catch {
        return;
      }

      const send = () => {
        if (
          !frame.isConnected ||
          internalIframeRef.current !== frame
        ) {
          return;
        }

        frame.contentWindow?.postMessage(
          {
            type: "vidrift:resume",
            currentTime: activeResumePosition,
          },
          targetOrigin,
        );
      };

      send();

      [350, 1000, 2200].forEach((delay) => {
        const timer = window.setTimeout(send, delay);
        resumeTimersRef.current.push(timer);
      });
    },
    [
      currentServer?.source,
      activeResumePosition,
    ],
  );

  const handleIframeLoad = useCallback(
    (event: SyntheticEvent<HTMLIFrameElement>) => {
      clearLoadingTimers();
      setConnectionSlow(false);

      sendVidRiftResume(event.currentTarget);

      /*
       * Keep the branded loader briefly after the iframe
       * load event so its exit feels intentional.
       */
      loadTimerRef.current = window.setTimeout(() => {
        setLoading(false);
        loadTimerRef.current = null;
      }, 550);
    },
    [sendVidRiftResume, clearLoadingTimers],
  );

  const changeServer = useCallback(
    async (index: number) => {
      if (
        index === safeIndex ||
        switchLockRef.current ||
        !servers[index]
      ) {
        setServerMenuOpen(false);
        return;
      }

      switchLockRef.current = true;
      setSwitching(true);
      setLoading(true);
      setConnectionSlow(false);
      setServerMenuOpen(false);

      try {
        await flushProgress?.();
      } catch (error) {
        console.error(
          "RyuFlixx: progress flush failed during server switch",
          error,
        );
      }

      const latestPosition = normalizeResumePosition(
        getCurrentTime?.(),
      );

      const bestPosition = latestPosition > 0
        ? latestPosition
        : normalizeResumePosition(
            handoffPosition ?? initialPosition,
          );

      if (bestPosition > 0) {
        setHandoffPosition(bestPosition);
      }

      const nextServer = servers[index];

      if (serverMemoryKey) {
        saveLastServer(serverMemoryKey, nextServer);
      }

      if (serverFallbackMemoryKey) {
        saveLastServer(
          serverFallbackMemoryKey,
          nextServer,
        );
      }

      clearResumeTimers();

      try {
        await Promise.resolve(onServerChange(index));
      } catch (error) {
        switchLockRef.current = false;
        setSwitching(false);
        console.error(
          "RyuFlixx: server switch failed",
          error,
        );
      }

      /*
       * If query-state navigation fails to update, unlock
       * the selector rather than leaving it permanently busy.
       */
      switchTimerRef.current = window.setTimeout(() => {
        switchLockRef.current = false;
        setSwitching(false);
        switchTimerRef.current = null;
      }, 12_000);
    },
    [
      safeIndex,
      servers,
      flushProgress,
      getCurrentTime,
      handoffPosition,
      initialPosition,
      serverMemoryKey,
      serverFallbackMemoryKey,
      clearResumeTimers,
      onServerChange,
    ],
  );

  const toggleFullscreen = useCallback(async () => {
    const shell = shellRef.current;
    if (!shell) return;

    try {
      if (document.fullscreenElement === shell) {
        await document.exitFullscreen();
      } else {
        await shell.requestFullscreen();
      }
    } catch (error) {
      /*
       * Some mobile browsers do not allow an arbitrary
       * container to enter fullscreen. The player still
       * occupies the entire available viewport in that case.
       */
      console.warn(
        "[RyuFlixx] Fullscreen request unavailable:",
        error,
      );
    }
  }, []);

  useEffect(() => {
    const updateFullscreen = () => {
      setIsFullscreen(
        document.fullscreenElement === shellRef.current,
      );
    };

    document.addEventListener(
      "fullscreenchange",
      updateFullscreen,
    );

    return () => {
      document.removeEventListener(
        "fullscreenchange",
        updateFullscreen,
      );
    };
  }, []);

  useEffect(() => {
    if (!serverMenuOpen) return;

    const handlePointerDown = (
      event: PointerEvent,
    ) => {
      const target = event.target;

      if (
        target instanceof Node &&
        serverMenuRef.current &&
        !serverMenuRef.current.contains(target)
      ) {
        setServerMenuOpen(false);
      }
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setServerMenuOpen(false);
      }
    };

    document.addEventListener(
      "pointerdown",
      handlePointerDown,
    );

    document.addEventListener(
      "keydown",
      handleKeyDown,
    );

    return () => {
      document.removeEventListener(
        "pointerdown",
        handlePointerDown,
      );

      document.removeEventListener(
        "keydown",
        handleKeyDown,
      );
    };
  }, [serverMenuOpen]);

  useEffect(
    () => () => {
      clearResumeTimers();
      clearLoadingTimers();

      if (switchTimerRef.current !== null) {
        window.clearTimeout(switchTimerRef.current);
      }
    },
    [clearResumeTimers, clearLoadingTimers],
  );

  const handleMenuPointerDown = (
    event: ReactPointerEvent<HTMLDivElement>,
  ) => {
    event.stopPropagation();
  };

  if (!currentServer) {
    return (
      <div className={styles.empty}>
        <div className={styles.emptyInner}>
          <span className={styles.emptyBrand}>RYUFLIX</span>
          <h2>No video source available</h2>
          <p>There are no playback sources available for this title.</p>
          {backHref && (
            <Link href={backHref} className={styles.emptyBack}>
              Go back
            </Link>
          )}
        </div>
      </div>
    );
  }

  const loadingImage = backdropUrl || posterUrl;
  const foregroundPoster = posterUrl || backdropUrl;

  return (
    <div
      ref={shellRef}
      className={styles.shell}
      data-fullscreen={isFullscreen ? "true" : "false"}
    >
      <iframe
        ref={setIframeRef}
        key={`${currentServer.title}-${iframeSource}`}
        src={iframeSource}
        title={`${title} — ${currentServer.title}`}
        className={styles.iframe}
        allow="autoplay *; fullscreen *; picture-in-picture; encrypted-media; accelerometer; gyroscope"
        allowFullScreen
        loading="eager"
        referrerPolicy="strict-origin-when-cross-origin"
        onLoad={handleIframeLoad}
      />

      <div
        className={`${styles.loading} ${
          loading ? styles.loadingVisible : styles.loadingHidden
        }`}
        aria-hidden={!loading}
        style={
          loadingImage
            ? {
                backgroundImage: `url("${loadingImage}")`,
              }
            : undefined
        }
      >
        <div className={styles.loadingBackdrop} />
        <div className={styles.loadingVignette} />

        <div className={styles.loadingWordmark}>
          RYUFLIX
        </div>

        <div className={styles.loadingComposition}>
          <div className={styles.loadingTitle} aria-hidden="true">
            {title}
          </div>

          <div className={styles.posterGlass}>
            {foregroundPoster && (
              <img
                src={foregroundPoster}
                alt=""
                className={styles.posterImage}
                draggable={false}
              />
            )}
            <div className={styles.posterSheen} />
          </div>

          <div className={styles.loadingCaption}>
            <span className={styles.loadingEyebrow}>
              NOW STREAMING
            </span>
            <span className={styles.loadingStatus}>
              {switching ? "Switching source" : "Preparing your stream"}
            </span>
            <span className={styles.loadingSubline}>
              {title}
            </span>

            <div className={styles.loadingTrack}>
              <span className={styles.loadingTrackProgress} />
            </div>

            {connectionSlow && (
              <span className={styles.loadingSlow}>
                Taking longer than expected. You can choose another source below.
              </span>
            )}
          </div>
        </div>
      </div>

      <div className={styles.topBar}>
        <div className={styles.topBarLeft}>
          {backHref && (
            <Link
              href={backHref}
              aria-label="Go back"
              className={styles.backButton}
            >
              <ArrowLeftIcon />
            </Link>
          )}

          <div className={styles.heading}>
            <span className={styles.headingTitle}>
              {title}
            </span>
            {subtitle && (
              <span className={styles.headingSubtitle}>
                {subtitle}
              </span>
            )}
          </div>
        </div>

        <div className={styles.topBarRight}>
          <span className={styles.topBrand}>RYUFLIX</span>
          <button
            type="button"
            onClick={() => void toggleFullscreen()}
            className={styles.iconButton}
            aria-label={
              isFullscreen ? "Exit fullscreen" : "Enter fullscreen"
            }
            title={
              isFullscreen ? "Exit fullscreen" : "Fullscreen"
            }
          >
            <FullscreenIcon active={isFullscreen} />
          </button>
        </div>
      </div>

      <div
        className={styles.bottomDock}
        ref={serverMenuRef}
        onPointerDown={handleMenuPointerDown}
      >
        <div
          className={`${styles.serverPanel} ${
            serverMenuOpen ? styles.serverPanelOpen : ""
          }`}
          aria-hidden={!serverMenuOpen}
        >
          <div className={styles.panelHeader}>
            <div>
              <span className={styles.panelEyebrow}>
                PLAYBACK OPTIONS
              </span>
              <h3>Choose a source</h3>
              <p>Switch sources if your current stream isn't working.</p>
            </div>

            <span className={styles.panelCount}>
              {servers.length} SOURCES
            </span>
          </div>

          <div className={styles.sourceList}>
            {servers.map((server, index) => {
              const active = index === safeIndex;

              return (
                <button
                  key={`${server.title}-${index}`}
                  type="button"
                  role="option"
                  aria-selected={active}
                  disabled={switching}
                  onClick={() => void changeServer(index)}
                  className={`${styles.sourceOption} ${
                    active ? styles.sourceOptionActive : ""
                  }`}
                >
                  <span className={styles.sourceNumber}>
                    {String(index + 1).padStart(2, "0")}
                  </span>

                  <span className={styles.sourceInfo}>
                    <span className={styles.sourceName}>
                      {server.title}
                    </span>

                    <span className={styles.sourceBadges}>
                      {server.recommended && (
                        <span className={styles.sourceBadgeRecommended}>
                          Recommended
                        </span>
                      )}
                      {server.fast && (
                        <span className={styles.sourceBadge}>
                          Fast
                        </span>
                      )}
                      {server.resumable && (
                        <span className={styles.sourceBadge}>
                          Resume
                        </span>
                      )}
                      {server.ads && (
                        <span className={styles.sourceBadgeMuted}>
                          Ads
                        </span>
                      )}
                    </span>
                  </span>

                  <span className={styles.sourceCheck}>
                    {active ? <CheckIcon /> : null}
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        <button
          type="button"
          onClick={() => setServerMenuOpen((open) => !open)}
          className={`${styles.serverPill} ${
            serverMenuOpen ? styles.serverPillOpen : ""
          }`}
          aria-expanded={serverMenuOpen}
          aria-haspopup="listbox"
          aria-label={`Playback source: ${currentServer.title}. ${
            serverMenuOpen ? "Close" : "Choose"
          } source`}
        >
          <span className={styles.pillSignal}>
            <span />
            <span />
            <span />
          </span>

          <span className={styles.pillCopy}>
            <span className={styles.pillEyebrow}>
              PLAYING FROM
            </span>
            <span className={styles.pillServer}>
              {currentServer.title}
            </span>
          </span>

          <span className={styles.pillDivider} />

          <span className={styles.pillChange}>
            {serverMenuOpen ? "Close" : "Sources"}
          </span>

          <span className={styles.pillChevron}>
            <ChevronIcon expanded={serverMenuOpen} />
          </span>
        </button>
      </div>

      {switching && (
        <div className={styles.switchNotice} role="status">
          Saving your progress…
        </div>
      )}
    </div>
  );
};

WatchPlayer.displayName = "WatchPlayer";

export default WatchPlayer;
