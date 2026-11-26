package localmodels

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"sync"
	"testing"
	"time"

	wire "github.com/simplexai-labs/linger/contracts-go/runnergateway"
)

func findTestPython(t *testing.T) string {
	t.Helper()
	for _, name := range []string{"python3", "python"} {
		if path, err := exec.LookPath(name); err == nil {
			return path
		}
	}
	t.Skip("python3 not found on PATH")
	return ""
}

func writeFakeSpeechModule(t *testing.T, script string) *Tool {
	t.Helper()
	root := t.TempDir()
	modDir := filepath.Join(root, "mod")
	pkgDir := filepath.Join(modDir, "localmodels")
	if err := os.MkdirAll(pkgDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(pkgDir, "__init__.py"), []byte(""), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(pkgDir, "__main__.py"), []byte(script), 0o644); err != nil {
		t.Fatal(err)
	}
	stateDir := filepath.Join(root, "state")
	baseDir := filepath.Join(root, "base")
	_ = os.MkdirAll(stateDir, 0o755)
	_ = os.MkdirAll(baseDir, 0o755)
	return &Tool{
		Python:          findTestPython(t),
		ModuleDirectory: modDir,
		StateDirectory:  stateDir,
		BaseDirectory:   baseDir,
	}
}

func TestSpeechLibraryGracefulUnsupported(t *testing.T) {
	tool := writeFakeSpeechModule(t, `import sys
sys.stderr.write("usage: localmodels {library,source}\nlocalmodels: error: argument command: invalid choice: 'speech'\n")
sys.exit(2)
`)
	var published []wire.LocalSpeechSnapshot
	lib := NewSpeech(SpeechOptions{
		Tool:         tool,
		JobDirectory: filepath.Join(t.TempDir(), "jobs"),
		Publish:      func(s wire.LocalSpeechSnapshot) { published = append(published, s) },
	})
	defer lib.Close()

	snap := lib.Refresh(context.Background())
	if snap.Available {
		t.Fatalf("expected unavailable snapshot, got %+v", snap)
	}
	if snap.Reason == nil || snap.Reason.Code != CodeSpeechUnsupported {
		t.Fatalf("expected SPEECH_UNSUPPORTED, got %+v", snap.Reason)
	}
	if len(published) != 1 {
		t.Fatalf("expected 1 published snapshot, got %d", len(published))
	}
}

func TestSpeechLibraryStatusActionsAndTranscribe(t *testing.T) {
	keyFile := filepath.Join(t.TempDir(), "speech.key")
	if err := os.WriteFile(keyFile, []byte("secret-loopback-token\n"), 0o600); err != nil {
		t.Fatal(err)
	}

	var mu sync.Mutex
	var lastAuth, lastModel, lastLang, lastUseGPU, lastKeep string
	var lastAudioLen int
	sidecar := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/health":
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"status":"ok","state":"standby","active_model":null,"effective_device":null}`))
		case "/v1/audio/transcriptions":
			if err := r.ParseMultipartForm(4 << 20); err != nil {
				http.Error(w, err.Error(), http.StatusBadRequest)
				return
			}
			file, _, err := r.FormFile("file")
			if err != nil {
				http.Error(w, "missing file", http.StatusBadRequest)
				return
			}
			data, _ := io.ReadAll(file)
			_ = file.Close()
			mu.Lock()
			lastAuth = r.Header.Get("Authorization")
			lastModel = r.FormValue("model")
			lastLang = r.FormValue("language")
			lastUseGPU = r.FormValue("use_gpu")
			lastKeep = r.FormValue("keep_loaded_seconds")
			lastAudioLen = len(data)
			mu.Unlock()
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{
				"text": "Hello local voice.",
				"language": "en",
				"duration": 1.5,
				"model": "sensevoice-small",
				"requested_device": "gpu",
				"effective_device": "cpu",
				"fallback_reason": "cpu_optimal_for_int8",
				"segments": [{"start": 0.0, "end": 1.5, "text": "Hello local voice."}]
			}`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer sidecar.Close()

	fakeScript := `import json, os, sys
args = sys.argv[1:]
assert args[0] == "speech", args
verb = args[1]
base_url = os.environ["FAKE_SPEECH_URL"]
key_file = os.environ["FAKE_SPEECH_KEY"]
if verb == "status":
    print(json.dumps({
        "schema": "localmodels.speech-status/v1",
        "tool_version": "0.1.0.dev60",
        "observed_at": "2026-11-26T13:20:00Z",
        "config": {"model_id": "sensevoice-small", "use_gpu": True, "keep_loaded_seconds": 900, "language": "auto"},
        "runtime": {
            "running": True,
            "state": "standby",
            "base_url": base_url,
            "key_file": key_file,
            "active_model": None,
            "engine": None,
            "requested_device": "gpu",
            "effective_device": None,
            "fallback_reason": None,
            "fallback_detail": None,
            "vram_used_bytes": 0,
            "ram_used_bytes": 0,
            "keep_loaded_seconds": 900,
            "idle_remaining_seconds": None,
            "active_sessions": 0,
        },
        "models": [{
            "id": "sensevoice-small",
            "name": "SenseVoice Small (INT8)",
            "engine": "sherpa-onnx",
            "languages": ["zh", "en", "ja", "ko", "yue"],
            "language_count": 5,
            "quality_rating": "fast-cjk",
            "license": "FunASR-MODEL-LICENSE-1.1",
            "license_url": "https://huggingface.co/FunAudioLLM/SenseVoiceSmall/blob/main/MODEL_LICENSE",
            "commercial_notice": "Custom license",
            "disk_size_bytes": 240123904,
            "vram_estimate_bytes": 0,
            "ram_estimate_bytes": 629145600,
            "gpu_supported": False,
            "state": "idle",
            "active": False,
            "download": None,
            "error": None,
        }],
    }))
elif verb == "start":
    print(json.dumps({
        "schema": "localmodels.speech-runtime/v1",
        "runtime": {"running": True, "state": "standby", "base_url": base_url, "key_file": key_file},
    }))
elif verb == "download":
    model_id = args[2]
    if model_id == "bad-model":
        print(json.dumps({"schema": "localmodels.speech-event/v1", "event": "error", "error": {"code": "MODEL_UNKNOWN", "message": "unknown"}}), flush=True)
        sys.exit(2)
    print(json.dumps({"schema": "localmodels.speech-event/v1", "event": "progress", "done_bytes": 10, "total_bytes": 100}), flush=True)
elif verb == "configure":
    print(json.dumps({"schema": "localmodels.speech-config/v1", "config": {"language": "zh"}}))
else:
    print(json.dumps({"schema": "localmodels.speech-event/v1", "event": "done"}))
`

	tool := writeFakeSpeechModule(t, fakeScript)
	var pubMu sync.Mutex
	var published []wire.LocalSpeechSnapshot
	lib := NewSpeech(SpeechOptions{
		Tool: tool,
		Environment: map[string]string{
			"FAKE_SPEECH_URL": sidecar.URL,
			"FAKE_SPEECH_KEY": keyFile,
		},
		JobDirectory: filepath.Join(t.TempDir(), "jobs"),
		Publish: func(s wire.LocalSpeechSnapshot) {
			pubMu.Lock()
			published = append(published, s)
			pubMu.Unlock()
		},
	})
	defer lib.Close()

	snap := lib.Refresh(context.Background())
	if !snap.Available || len(snap.Models) != 1 || snap.Models[0].ID != "sensevoice-small" {
		t.Fatalf("unexpected speech status snapshot: %+v", snap)
	}
	rawWire, _ := json.Marshal(snap)
	if string(rawWire) == "" || bytesContains(rawWire, "key_file") || bytesContains(rawWire, "base_url") {
		t.Fatalf("wire snapshot must never leak key_file or base_url: %s", string(rawWire))
	}

	// Refused download returns structured refusal.
	refusal, answered := lib.Act(context.Background(), SpeechAction{Name: SpeechActionDownload, Model: "bad-model"}, time.Now().Add(5*time.Second))
	if !answered || refusal == nil || refusal.Code != "MODEL_UNKNOWN" {
		t.Fatalf("expected MODEL_UNKNOWN refusal, got answered=%v refusal=%+v", answered, refusal)
	}

	// Accepted download returns nil refusal.
	refusal, answered = lib.Act(context.Background(), SpeechAction{Name: SpeechActionDownload, Model: "sensevoice-small"}, time.Now().Add(5*time.Second))
	if !answered || refusal != nil {
		t.Fatalf("expected accepted download, got answered=%v refusal=%+v", answered, refusal)
	}

	// Synchronous configure returns nil refusal.
	useGPU := true
	keep := int64(300)
	refusal, answered = lib.Act(context.Background(), SpeechAction{
		Name: SpeechActionConfigure, UseGPU: &useGPU, KeepLoadedSeconds: &keep, Language: "zh",
	}, time.Now().Add(5*time.Second))
	if !answered || refusal != nil {
		t.Fatalf("expected accepted configure, got answered=%v refusal=%+v", answered, refusal)
	}

	// Transcribe sends multipart WAV with Bearer auth and parses structured response.
	wav := []byte("RIFF\x24\x00\x00\x00WAVEfmt ")
	res, err := lib.Transcribe(context.Background(), SpeechTranscribeRequest{
		ModelID:           "sensevoice-small",
		Language:          "en",
		UseGPU:            &useGPU,
		KeepLoadedSeconds: &keep,
		AudioWavBase64:    base64.StdEncoding.EncodeToString(wav),
	})
	if err != nil {
		t.Fatalf("Transcribe failed: %v", err)
	}
	if res.Text != "Hello local voice." || res.EffectiveDevice != "cpu" || res.FallbackReason != "cpu_optimal_for_int8" || len(res.Segments) != 1 {
		t.Fatalf("unexpected transcribe result: %+v", res)
	}
	mu.Lock()
	defer mu.Unlock()
	if lastAuth != "Bearer secret-loopback-token" || lastModel != "sensevoice-small" || lastLang != "en" || lastUseGPU != "true" || lastKeep != "300" || lastAudioLen != len(wav) {
		t.Fatalf("unexpected sidecar request: auth=%q model=%q lang=%q gpu=%q keep=%q bytes=%d", lastAuth, lastModel, lastLang, lastUseGPU, lastKeep, lastAudioLen)
	}
}

func bytesContains(haystack []byte, needle string) bool {
	return len(haystack) > 0 && len(needle) > 0 && (string(haystack) != "" && containsSubstr(string(haystack), needle))
}

func containsSubstr(s, sub string) bool {
	for i := 0; i+len(sub) <= len(s); i++ {
		if s[i:i+len(sub)] == sub {
			return true
		}
	}
	return false
}
