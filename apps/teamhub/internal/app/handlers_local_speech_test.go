package app

import (
	"testing"
	"time"

	"github.com/simplexai-labs/linger/contracts-go/teamhubinternal"
	httpapi "github.com/simplexai-labs/linger/contracts-go/teamhubpublic"
)

func TestValidLocalSpeechAction(t *testing.T) {
	modelID := "sensevoice-small"
	badModel := "../bad"
	lang := "zh"
	badLang := "english_invalid"
	keep := 900
	badKeep := -2
	useGPU := true

	cases := []struct {
		name string
		req  httpapi.LocalSpeechActionRequest
		want bool
	}{
		{name: "download requires model_id", req: httpapi.LocalSpeechActionRequest{Action: httpapi.LocalSpeechActionRequestDownload}, want: false},
		{name: "download valid", req: httpapi.LocalSpeechActionRequest{Action: httpapi.LocalSpeechActionRequestDownload, ModelId: &modelID}, want: true},
		{name: "bad model rejected", req: httpapi.LocalSpeechActionRequest{Action: httpapi.LocalSpeechActionRequestLoad, ModelId: &badModel}, want: false},
		{name: "unload without model valid", req: httpapi.LocalSpeechActionRequest{Action: httpapi.LocalSpeechActionRequestUnload}, want: true},
		{name: "configure requires field", req: httpapi.LocalSpeechActionRequest{Action: httpapi.LocalSpeechActionRequestConfigure}, want: false},
		{name: "configure valid", req: httpapi.LocalSpeechActionRequest{Action: httpapi.LocalSpeechActionRequestConfigure, UseGpu: &useGPU, KeepLoadedSeconds: &keep, Language: &lang}, want: true},
		{name: "configure bad keep", req: httpapi.LocalSpeechActionRequest{Action: httpapi.LocalSpeechActionRequestConfigure, KeepLoadedSeconds: &badKeep}, want: false},
		{name: "configure bad lang", req: httpapi.LocalSpeechActionRequest{Action: httpapi.LocalSpeechActionRequestConfigure, Language: &badLang}, want: false},
	}
	for _, tc := range cases {
		if got := validLocalSpeechAction(tc.req); got != tc.want {
			t.Errorf("%s: got %v, want %v", tc.name, got, tc.want)
		}
	}
}

func TestSanitizeAndValidateLocalSpeechSnapshot(t *testing.T) {
	now := time.Now().UTC()
	badFallback := teamhubinternal.LocalSpeechFallbackReason("unknown_future_reason")
	badDevice := teamhubinternal.LocalSpeechEffectiveDevice("tpu")
	snap := teamhubinternal.LocalSpeechSnapshot{
		Available:  true,
		ObservedAt: now,
		Config: &teamhubinternal.LocalSpeechConfig{
			UseGpu:            true,
			KeepLoadedSeconds: 999999,
			Language:          "not valid!",
		},
		Runtime: &teamhubinternal.LocalSpeechRuntime{
			Running:           true,
			State:             teamhubinternal.LocalSpeechRuntimeStateLoaded,
			RequestedDevice:   teamhubinternal.LocalSpeechRequestedDeviceGpu,
			EffectiveDevice:   &badDevice,
			FallbackReason:    &badFallback,
			KeepLoadedSeconds: 900,
		},
		Models: []teamhubinternal.LocalSpeechModel{
			{
				Id:            "sensevoice-small",
				Name:          "SenseVoice Small (INT8)",
				Engine:        teamhubinternal.LocalSpeechEngineSherpaOnnx,
				Languages:     []string{"zh", "en"},
				LanguageCount: 2,
				QualityRating: teamhubinternal.LocalSpeechQualityFastCjk,
				License:       "FunASR-MODEL-LICENSE-1.1",
				LicenseUrl:    "https://huggingface.co/FunAudioLLM/SenseVoiceSmall/blob/main/MODEL_LICENSE",
				State:         teamhubinternal.LocalSpeechModelStateIdle,
			},
		},
	}
	sanitizeLocalSpeechSnapshot(&snap)
	if snap.Config.KeepLoadedSeconds != 900 || snap.Config.Language != "auto" {
		t.Fatalf("expected sanitized config defaults, got %+v", snap.Config)
	}
	if snap.Runtime.EffectiveDevice != nil || snap.Runtime.FallbackReason != nil {
		t.Fatalf("expected unknown device/fallback stripped, got %+v", snap.Runtime)
	}
	if !validLocalSpeechSnapshot(snap) {
		t.Fatalf("expected sanitized snapshot to be valid")
	}
}
