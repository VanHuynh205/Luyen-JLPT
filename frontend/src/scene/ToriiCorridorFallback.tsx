import type { ResolvedTheme } from "@/hooks/useThemePreference";

export interface ToriiCorridorFallbackProps {
  theme: ResolvedTheme;
  gateIndex?: number;
  mode?: "eco" | "static2d";
  className?: string;
}

const MORNING_SCRIM_BACKGROUND =
  "linear-gradient(180deg, rgba(249,246,241,0.16) 0%, rgba(249,246,241,0.06) 48%, rgba(249,246,241,0.22) 100%)";

const NIGHT_SCRIM_BACKGROUND =
  "radial-gradient(circle at 22% 62%, rgba(255,184,92,0.16) 0%, rgba(255,184,92,0) 34%), radial-gradient(circle at 78% 62%, rgba(255,184,92,0.16) 0%, rgba(255,184,92,0) 34%), linear-gradient(180deg, rgba(8,14,34,0.72) 0%, rgba(17,26,52,0.56) 52%, rgba(12,18,38,0.76) 100%)";

export function ToriiCorridorFallback({
  theme,
  gateIndex,
  mode,
  className,
}: ToriiCorridorFallbackProps) {
  const isNight = theme === "dark" || gateIndex === 6;
  const containerClassName = className
    ? `relative overflow-hidden ${className}`
    : "relative h-full w-full overflow-hidden";

  return (
    <div
      data-ocid="torii.fallback"
      data-scene-theme={theme}
      data-scene-atmosphere={isNight ? "night" : "morning"}
      data-backdrop-mode={mode ?? "static2d"}
      aria-hidden="true"
      className={containerClassName}
    >
      <picture className="block h-full w-full">
        <source
          media="(orientation: portrait)"
          srcSet="/assets/backgrounds/torii-corridor-portrait.webp"
        />
        <img
          src="/assets/backgrounds/torii-corridor-landscape.webp"
          alt=""
          decoding="async"
          fetchPriority="high"
          className="h-full w-full select-none object-cover object-center"
        />
      </picture>
      <div
        data-ocid="torii.fallback.scrim"
        aria-hidden="true"
        className="pointer-events-none absolute inset-0"
        style={{
          background: isNight
            ? NIGHT_SCRIM_BACKGROUND
            : MORNING_SCRIM_BACKGROUND,
        }}
      />
    </div>
  );
}
