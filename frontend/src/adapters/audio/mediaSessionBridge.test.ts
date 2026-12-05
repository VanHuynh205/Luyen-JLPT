import { describe, expect, it } from "vitest";
import {
  attachMediaSession,
  sanitizeMediaMetadata,
} from "./mediaSessionBridge";

describe("sanitizeMediaMetadata (SEC-E9-03)", () => {
  it("strips Signed URLs, tokens, and email addresses from lock-screen metadata", () => {
    const clean = sanitizeMediaMetadata({
      title: "Đề 2024-07 https://abc.supabase.co/storage?token=secret123",
      subtitle: "user@example.com · Mondai 1",
    });
    expect(clean.title).not.toContain("supabase.co");
    expect(clean.title).not.toContain("token=");
    expect(clean.artist).not.toContain("@");
    expect(clean.title).toContain("Đề 2024-07");
    expect(clean.artist).toContain("Mondai 1");
  });

  it("truncates metadata fields to at most 80 characters", () => {
    const clean = sanitizeMediaMetadata({
      title: "A".repeat(120),
      subtitle: "B".repeat(120),
      sectionLabel: "C".repeat(120),
    });
    expect(clean.title.length).toBeLessThanOrEqual(80);
    expect(clean.artist.length).toBeLessThanOrEqual(80);
    expect(clean.album.length).toBeLessThanOrEqual(80);
  });

  it("no-ops cleanly when navigator.mediaSession is absent", () => {
    const bridge = attachMediaSession({
      onPlay: () => {},
      onPause: () => {},
      onStop: () => {},
    });
    expect(() => {
      bridge.updateMetadata({ title: "Đề 2024-07", subtitle: "Mondai 1" });
      bridge.updatePlayback({
        status: "playing",
        currentTime: 5,
        duration: 60,
        playbackRate: 1,
        tier: "offline-opus",
      });
      bridge.clear();
    }).not.toThrow();
  });
});
