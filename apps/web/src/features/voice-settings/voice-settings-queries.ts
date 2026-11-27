import { queryOptions } from "@tanstack/react-query";

import { publishVoiceMediaPolicy } from "@/features/rooms/voice-control/use-voice-media-policy";
import { teamHubData } from "@/features/teamhub/teamhub-api";
import type { TeamHubClient } from "@/features/teamhub/teamhub-client";
import type {
  TeamHubLocalSpeechActionRequest,
  TeamHubUpdateVoiceSettingsRequest,
  TeamHubVoiceSettings,
} from "@/features/teamhub/teamhub-types";

const voiceSettingsPath = "/v0/tenants/{tenantId}/voice-settings";
const localSpeechPath =
  "/v0/tenants/{tenantId}/local-computers/{computerId}/local-speech";
const localSpeechActionPath =
  "/v0/tenants/{tenantId}/local-computers/{computerId}/local-speech/actions";

export const DEFAULT_VOICE_SETTINGS: TeamHubVoiceSettings = {
  keep_loaded_seconds: 900,
  language: "auto",
  silence_timeout_seconds: 0,
  speech_provider: "auto",
  use_gpu: true,
};

type VoiceSettingsListener = (
  tenantId: string,
  settings: TeamHubVoiceSettings,
) => void;
const settingsListeners = new Set<VoiceSettingsListener>();
const cachedSettingsByTenant = new Map<string, TeamHubVoiceSettings>();

/**
 * Publishes updated voice settings to in-tab subscribers (such as active
 * dictation controllers) without requiring every consumer to mount React Query.
 */
export function publishVoiceSettings(
  tenantId: string,
  settings: TeamHubVoiceSettings,
) {
  cachedSettingsByTenant.set(tenantId, settings);
  for (const listener of settingsListeners) listener(tenantId, settings);
}

export function subscribeVoiceSettings(listener: VoiceSettingsListener) {
  settingsListeners.add(listener);
  return () => {
    settingsListeners.delete(listener);
  };
}

export function clearCachedVoiceSettingsForTest() {
  cachedSettingsByTenant.clear();
}

export function voiceSettingsQueryKey(tenantId: string) {
  return ["teamhub", tenantId, "voice-settings"] as const;
}

export function tenantLocalSpeechQueryKey(tenantId: string) {
  return ["teamhub", tenantId, "local-speech"] as const;
}

export function localSpeechQueryKey(tenantId: string, computerId: string) {
  return [...tenantLocalSpeechQueryKey(tenantId), computerId] as const;
}

export function localSpeechActionMutationKey(
  tenantId: string,
  computerId: string,
) {
  return ["teamhub", tenantId, "local-speech-action", computerId] as const;
}

export function voiceSettingsQueryOptions(
  client: TeamHubClient,
  tenantId: string,
) {
  return queryOptions({
    queryFn: async ({ signal }) => {
      const settings = await teamHubData(
        client.api.GET(voiceSettingsPath, {
          params: { path: { tenantId } },
          signal,
        }),
      );
      publishVoiceSettings(tenantId, settings);
      return settings;
    },
    queryKey: voiceSettingsQueryKey(tenantId),
    refetchOnMount: "always",
    refetchOnWindowFocus: true,
    retry: false,
  });
}

export async function updateVoiceSettings(
  client: TeamHubClient,
  tenantId: string,
  body: TeamHubUpdateVoiceSettingsRequest,
) {
  const updated = await teamHubData(
    client.api.PUT(voiceSettingsPath, {
      body,
      params: { path: { tenantId } },
    }),
  );
  publishVoiceSettings(tenantId, updated);
  return updated;
}

export function localSpeechQueryOptions(
  client: TeamHubClient,
  tenantId: string,
  computerId: string,
) {
  return queryOptions({
    queryFn: ({ signal }) =>
      teamHubData(
        client.api.GET(localSpeechPath, {
          params: { path: { computerId, tenantId } },
          signal,
        }),
      ),
    queryKey: localSpeechQueryKey(tenantId, computerId),
    refetchOnMount: "always",
    refetchOnWindowFocus: true,
    retry: false,
  });
}

export function refreshLocalComputerSpeech(
  client: TeamHubClient,
  tenantId: string,
  computerId: string,
) {
  return teamHubData(
    client.api.POST(localSpeechPath, {
      params: { path: { computerId, tenantId } },
    }),
  );
}

export function actOnLocalComputerSpeech(
  client: TeamHubClient,
  tenantId: string,
  computerId: string,
  body: TeamHubLocalSpeechActionRequest,
) {
  return teamHubData(
    client.api.POST(localSpeechActionPath, {
      body,
      params: { path: { computerId, tenantId } },
    }),
  );
}

/**
 * Reads the latest VoiceMediaPolicy and broadcasts it to every in-tab
 * subscriber so Voice Mode, Pocket Notes, and Meeting Recording reflect
 * local/cloud speech changes immediately.
 */
export async function refreshVoiceMediaPolicy(
  client: TeamHubClient,
  tenantId: string,
) {
  const policy = await teamHubData(
    client.api.GET("/v0/tenants/{tenantId}/voice-media-policy", {
      params: { path: { tenantId } },
    }),
  ).catch(() => undefined);
  if (policy) publishVoiceMediaPolicy(tenantId, policy);
  return policy;
}

/**
 * Fetches the tenant's silence auto-stop timeout in seconds for dictation
 * controllers (returns 0 if unset, unavailable, or using a test mock client).
 */
export async function readVoiceSilenceTimeoutSeconds(
  client: TeamHubClient | undefined,
  tenantId: string,
  signal?: AbortSignal,
): Promise<number> {
  const cached = cachedSettingsByTenant.get(tenantId);
  if (!client?.api?.GET) {
    return cached?.silence_timeout_seconds ?? 0;
  }
  try {
    const settings = await teamHubData(
      client.api.GET(voiceSettingsPath, {
        params: { path: { tenantId } },
        signal,
      }),
    );
    publishVoiceSettings(tenantId, settings);
    return settings.silence_timeout_seconds;
  } catch {
    return cached?.silence_timeout_seconds ?? 0;
  }
}
