// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { usePocketDictation } from "@/features/rooms/pocket-notes/use-pocket-dictation";
import type { VoiceModeEvent } from "@/features/rooms/chat/voice-mode/voice-mode-controller";
import type { VoiceModeSession } from "@/features/rooms/chat/voice-mode/voice-mode-session";
import { createVoiceModeSessionEngine } from "@/features/rooms/chat/voice-mode/voice-mode-session-engine";
import {
  TeamHubRuntimeProvider,
  type TeamHubRuntime,
} from "@/features/teamhub/teamhub-runtime";
import { createTestTeamHubRuntime } from "@/test/teamhub-test-runtime";

import { createDictationSilenceTimer } from "./dictation-silence-timer";
import {
  clearCachedVoiceSettingsForTest,
  DEFAULT_VOICE_SETTINGS,
  publishVoiceSettings,
} from "./voice-settings-queries";

interface DictationConnection {
  close: ReturnType<typeof vi.fn>;
  level?: (level: number) => void;
  receive: (event: VoiceModeEvent) => void;
}

const mocks = vi.hoisted(() => ({
  dictationConnections: [] as DictationConnection[],
  liveClose: vi.fn(async () => undefined),
  liveOpened: undefined as
    | {
        channel?: (connection: unknown) => void;
        providerReady?: (ready: boolean) => void;
        receive: (event: VoiceModeEvent) => void;
      }
    | undefined,
}));

vi.mock("@/features/rooms/chat/voice-mode/voice-mode-transport", () => ({
  openVoiceMode: async (input: {
    level?: (level: number) => void;
    receive: (event: VoiceModeEvent) => void;
  }) => {
    const connection: DictationConnection = {
      close: vi.fn(async () => undefined),
      level: input.level,
      receive: input.receive,
    };
    mocks.dictationConnections.push(connection);
    return {
      close: connection.close,
      commit: async () => undefined,
      setMuted: async () => undefined,
    };
  },
}));

vi.mock("@/features/rooms/chat/voice-mode/live/voice-live-transport", () => ({
  openVoiceLive: async (input: {
    channel?: (connection: unknown) => void;
    providerReady?: (ready: boolean) => void;
    receive: (event: VoiceModeEvent) => void;
  }) => {
    mocks.liveOpened = input;
    const connection = {
      active: () => true,
      close: mocks.liveClose,
      commit: async () => undefined,
      send: vi.fn(),
      setMuted: async () => undefined,
      setSoundOff: vi.fn(),
      voiceSessionId: "live-1",
    };
    input.channel?.(connection);
    input.providerReady?.(true);
    return connection;
  },
}));

vi.mock("livekit-client", () => ({}));

afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
  mocks.dictationConnections.length = 0;
  mocks.liveOpened = undefined;
  clearCachedVoiceSettingsForTest();
});

describe("dictation Stop after silence timer", () => {
  it("resets on activity and fires once after configured silence, and does nothing when disabled (0)", () => {
    vi.useFakeTimers();
    const onStop = vi.fn();
    const timer = createDictationSilenceTimer(onStop);

    timer.setTimeoutSeconds(0);
    timer.setActive(true);
    vi.advanceTimersByTime(60_000);
    expect(onStop).not.toHaveBeenCalled();

    timer.setTimeoutSeconds(5);
    vi.advanceTimersByTime(4_000);
    timer.noteActivity();
    vi.advanceTimersByTime(4_000);
    expect(onStop).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1_000);
    expect(onStop).toHaveBeenCalledTimes(1);
    timer.dispose();
  });

  it("auto-stops Pocket Notes dictation after silence and resets when speech arrives", async () => {
    vi.useFakeTimers();
    const runtime = createTestTeamHubRuntime();
    runtime.server.on("GET", "/v0/tenants/{tenantId}/voice-settings", () => ({
      ...DEFAULT_VOICE_SETTINGS,
      silence_timeout_seconds: 5,
    }));

    const wrapper = ({ children }: { children: ReactNode }) => (
      <TeamHubRuntimeProvider runtime={runtime}>
        {children}
      </TeamHubRuntimeProvider>
    );

    const { result, unmount } = renderHook(
      () =>
        usePocketDictation({
          onTurn: vi.fn(),
          roomId: "room-1",
          tenantId: "tenant-1",
        }),
      { wrapper },
    );

    // Flush initial settings fetch before starting.
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    await act(async () => {
      result.current.start();
      await Promise.resolve();
    });
    expect(result.current.active).toBe(true);
    expect(mocks.dictationConnections).toHaveLength(1);

    // 4s of silence + speech activity resets countdown.
    await act(async () => {
      vi.advanceTimersByTime(4_000);
      mocks.dictationConnections[0]!.level?.(0.35);
      vi.advanceTimersByTime(4_000);
    });
    expect(result.current.active).toBe(true);

    // Full 5s of silence stops dictation cleanly.
    await act(async () => {
      vi.advanceTimersByTime(1_000);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(mocks.dictationConnections[0]!.close).toHaveBeenCalledTimes(1);
    expect(result.current.active).toBe(false);
    unmount();
  });

  it("auto-stops Voice Mode dictation after silence, while Live Voice Mode is unaffected", async () => {
    vi.useFakeTimers();
    const tenantId = "tenant-northstar";
    publishVoiceSettings(tenantId, {
      ...DEFAULT_VOICE_SETTINGS,
      silence_timeout_seconds: 3,
    });

    const target = {
      accountId: "account-1",
      roomId: "room-1",
      roomName: "General",
      tenantId,
    };
    const prefix = { body: "", documentReferences: [], mentions: [] };
    const mockRuntime = {
      client: {},
      composition: { kind: "plain" },
    } as unknown as TeamHubRuntime;

    // 1. Dictation mode auto-stops after 3s of silence.
    let dictationSession: VoiceModeSession | undefined;
    const dictationEngine = createVoiceModeSessionEngine({
      bindings: new Map(),
      deps: () => ({
        hardware: null,
        queryClient: undefined,
        runtime: mockRuntime,
      }),
      publish: (next) => {
        dictationSession = next;
      },
      publishLevel: vi.fn(),
    });

    dictationEngine.start(target, prefix, { dictation: true, live: false });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(dictationSession?.state.status).toBe("listening");

    await act(async () => {
      vi.advanceTimersByTime(3_000);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(mocks.dictationConnections[0]!.close).toHaveBeenCalledTimes(1);
    dictationEngine.dispose();

    // 2. Live mode NEVER auto-stops on silence timeout.
    let liveSession: VoiceModeSession | undefined;
    const liveEngine = createVoiceModeSessionEngine({
      bindings: new Map(),
      deps: () => ({
        hardware: null,
        queryClient: undefined,
        runtime: mockRuntime,
      }),
      publish: (next) => {
        liveSession = next;
      },
      publishLevel: vi.fn(),
    });

    liveEngine.start(target, prefix, { dictation: true, live: true });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(liveSession?.state.status).toBe("listening");
    expect(liveSession?.live).toBeDefined();

    await act(async () => {
      vi.advanceTimersByTime(30_000);
      await Promise.resolve();
    });
    expect(mocks.liveClose).not.toHaveBeenCalled();
    expect(liveSession?.entered).toBe(true);
    liveEngine.dispose();
  });
});
