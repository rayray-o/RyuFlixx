import { NextRequest, NextResponse } from "next/server";
import { env } from "@/utils/env";

const CACHE_HEADERS = {
  "Cache-Control":
    "public, max-age=3600, s-maxage=86400, stale-while-revalidate=604800",
};

const SHORT_CACHE_HEADERS = {
  "Cache-Control":
    "public, max-age=60, s-maxage=300, stale-while-revalidate=3600",
};

export async function GET(request: NextRequest) {
  const movieId = request.nextUrl.searchParams.get("id");

  if (!movieId || !/^\d+$/.test(movieId)) {
    return NextResponse.json(
      { logo: null },
      {
        status: 400,
        headers: { "Cache-Control": "no-store" },
      },
    );
  }

  try {
    const response = await fetch(
      `https://api.themoviedb.org/3/movie/${movieId}/images?include_image_language=en,null`,
      {
        headers: {
          Authorization: `Bearer ${env.NEXT_PUBLIC_TMDB_ACCESS_TOKEN}`,
          accept: "application/json",
        },
        next: {
          revalidate: 86400,
        },
      },
    );

    if (!response.ok) {
      return NextResponse.json(
        { logo: null },
        { headers: SHORT_CACHE_HEADERS },
      );
    }

    const data = await response.json();
    const logos = Array.isArray(data.logos) ? data.logos : [];

    const englishLogo =
      logos.find(
        (logo: { iso_639_1?: string | null }) =>
          logo.iso_639_1 === "en",
      ) ??
      logos.find(
        (logo: { iso_639_1?: string | null }) =>
          logo.iso_639_1 === null,
      ) ??
      logos[0];

    if (!englishLogo?.file_path) {
      return NextResponse.json(
        { logo: null },
        { headers: CACHE_HEADERS },
      );
    }

    return NextResponse.json(
      {
        logo: `https://image.tmdb.org/t/p/original${englishLogo.file_path}`,
      },
      { headers: CACHE_HEADERS },
    );
  } catch {
    return NextResponse.json(
      { logo: null },
      { headers: SHORT_CACHE_HEADERS },
    );
  }
}
