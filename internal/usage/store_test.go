package usage

import (
	"encoding/json"
	"net/url"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"testing"
	"time"
)

func testStore(t *testing.T) (*Store, string) {
	t.Helper()
	path := filepath.Join(t.TempDir(), "usage.sqlite")
	s, e := Open(path)
	if e != nil {
		t.Fatal(e)
	}
	t.Cleanup(func() { _ = s.Close() })
	return s, path
}
func sample(id, key, provider string) Record {
	r := Record{RequestID: id, APIKey: key, IsNativeKey: true, Provider: provider, Model: "model-" + provider, AuthID: "private-auth-" + provider, RequestedAt: time.Date(2026, 12, 6, 1, 0, 0, 0, time.UTC), Latency: 2 * time.Second, TTFT: 100 * time.Millisecond, Stream: true}
	r.Detail = Detail{InputTokens: 100, OutputTokens: 50, ReasoningTokens: 20, CachedTokens: 30, TotalTokens: 150}
	return r
}
func window(t *testing.T) Filter {
	t.Helper()
	f, e := ParseFilter(url.Values{"start": {"2026-12-01"}, "end": {"2026-12-10"}}, time.Now(), "Asia/Shanghai")
	if e != nil {
		t.Fatal(e)
	}
	return f
}
func ingest(t *testing.T, s *Store, r Record) {
	t.Helper()
	if ok, e := s.Ingest(r); e != nil || !ok {
		t.Fatalf("ingest=%v %v", ok, e)
	}
}

func TestKeyProviderIsolationDedupAndAuthoritativeTotal(t *testing.T) {
	s, _ := testStore(t)
	a := sample("a", "sk-client-secret-one", "codex")
	ingest(t, s, a)
	b := sample("b", "sk-client-secret-one", "gemini")
	b.Detail.TotalTokens = 170
	ingest(t, s, b)
	ingest(t, s, sample("c", "sk-client-secret-two", "codex"))
	if inserted, e := s.Ingest(a); e != nil || inserted {
		t.Fatal("duplicate counted", inserted, e)
	}
	f := window(t)
	totals, e := s.Summary(f)
	if e != nil || totals.Calls != 3 || totals.Total != 470 || totals.Reasoning != 60 || totals.CacheRead != 90 {
		t.Fatalf("wrong counters: %+v %v", totals, e)
	}
	f.Client = s.ClientID(a.APIKey, "", true)
	totals, e = s.Summary(f)
	if e != nil || totals.Calls != 2 || totals.Total != 320 {
		t.Fatal(totals, e)
	}
	f.Provider = "gemini"
	totals, e = s.Summary(f)
	if e != nil || totals.Calls != 1 || totals.Total != 170 {
		t.Fatal(totals, e)
	}
	for _, dim := range []string{"clients", "providers", "models", "accounts"} {
		groups, e := s.Groups(f, dim)
		if e != nil || len(groups) != 1 || groups[0].Total != 170 {
			t.Fatalf("group %s: %+v %v", dim, groups, e)
		}
	}
	items, total, e := s.Events(f)
	if e != nil || total != 1 || len(items) != 1 || items[0].Provider != "gemini" {
		t.Fatal(items, total, e)
	}
}

func TestPersistenceSyncAndPrivacy(t *testing.T) {
	s, path := testStore(t)
	key := "sk-actual-private-client-123456"
	ingest(t, s, sample("event1", key, "codex"))
	id := s.ClientID(key, "", true)
	if e := s.SyncKeys([]KeyInput{{Key: key, Name: "超超"}, {Key: "sk-unused-key-123456", Name: "未使用"}}); e != nil {
		t.Fatal(e)
	}
	groups, e := s.Groups(window(t), "clients")
	if e != nil || len(groups) != 2 {
		t.Fatal(groups, e)
	}
	if groups[0].Name != "超超" || groups[0].Calls != 1 {
		t.Fatal(groups)
	}
	if e = s.SyncKeys([]KeyInput{{Key: key, Name: "改名后"}}); e != nil {
		t.Fatal(e)
	}
	if e = s.SyncKeys([]KeyInput{}); e != nil {
		t.Fatal(e)
	}
	if e = s.Close(); e != nil {
		t.Fatal(e)
	}
	reopened, e := Open(path)
	if e != nil {
		t.Fatal(e)
	}
	defer reopened.Close()
	if reopened.ClientID(key, "", true) != id {
		t.Fatal("identity changed after restart")
	}
	groups, e = reopened.Groups(window(t), "clients")
	if e != nil || len(groups) != 1 || groups[0].Name != "改名后" || groups[0].Configured {
		t.Fatal(groups, e)
	}
	for _, suffix := range []string{"", "-wal"} {
		raw, e := os.ReadFile(path + suffix)
		if e != nil && suffix == "" {
			t.Fatal(e)
		}
		if strings.Contains(string(raw), key) || strings.Contains(string(raw), "private-auth-codex") {
			t.Fatal("persisted a raw secret")
		}
	}
	jsonBytes, _ := json.Marshal(groups)
	if strings.Contains(string(jsonBytes), key) {
		t.Fatal("API exposed secret")
	}
	// Windows uses inherited access-control lists rather than POSIX permission bits.
	if runtime.GOOS != "windows" {
		info, err := os.Stat(path)
		if err != nil {
			t.Fatal(err)
		}
		if info.Mode().Perm() != 0600 {
			t.Fatal("database permissions", info.Mode())
		}
	}
}

func TestNativeAndPluginIdentityNamespaces(t *testing.T) {
	s, _ := testStore(t)
	key := "same-principal"
	a := s.ClientID(key, "config-inline", true)
	b := s.ClientID(key, "config-api-key", true)
	c := s.ClientID(key, "third-party", false)
	if a != b || a == c || c == s.ClientID(key, "another-plugin", false) {
		t.Fatal("identity namespaces are incorrect")
	}
	if MaskKey("short") == "short" {
		t.Fatal("short key exposed")
	}
}

func TestFailureMissingUsageGenerationAndValidation(t *testing.T) {
	s, _ := testStore(t)
	r := sample("failed", "sk-a-long-key-123", "codex")
	r.Failed = true
	r.Failure.StatusCode = 429
	r.Detail = Detail{}
	ingest(t, s, r)
	r = sample("count", "sk-a-long-key-123", "codex")
	no := false
	r.Generate = &no
	r.Stream = false
	ingest(t, s, r)
	f := window(t)
	total, _ := s.Summary(f)
	if total.Calls != 1 || total.Failures != 1 || total.MissingUsage != 1 {
		t.Fatal(total)
	}
	f.Kind = "all"
	total, _ = s.Summary(f)
	if total.Calls != 2 {
		t.Fatal(total)
	}
	f.Status = "success"
	total, _ = s.Summary(f)
	if total.Calls != 1 {
		t.Fatal(total)
	}
	if total.AvgTTFT != nil {
		t.Fatal("non-stream TTFT should be unavailable")
	}
	r.RequestID = ""
	if _, e := s.Ingest(r); e == nil {
		t.Fatal("accepted missing ID")
	}
	r.RequestID = "invalid"
	r.Detail.TotalTokens = -1
	if _, e := s.Ingest(r); e == nil {
		t.Fatal("accepted negative tokens")
	}
	if s.Health()["ingest_errors_since_start"] != int64(2) {
		t.Fatal(s.Health())
	}
}

func TestLocalDatesAndDSTTrend(t *testing.T) {
	s, _ := testStore(t)
	a := sample("a", "key", "gemini")
	a.RequestedAt = time.Date(2026, 12, 5, 15, 59, 0, 0, time.UTC)
	ingest(t, s, a)
	b := a
	b.RequestID = "b"
	b.RequestedAt = a.RequestedAt.Add(time.Minute)
	ingest(t, s, b)
	f, e := ParseFilter(url.Values{"start": {"2026-12-06"}, "end": {"2026-12-06"}}, time.Now(), "Asia/Shanghai")
	if e != nil {
		t.Fatal(e)
	}
	sum, _ := s.Summary(f)
	if sum.Calls != 1 {
		t.Fatal(sum)
	}
	trend, e := s.Trend(f)
	if e != nil || len(trend) != 1 || trend[0].At != "2026-12-06" {
		t.Fatal(trend, e)
	}
	for i, hour := range []int{5, 6} {
		r := sample(string(rune('c'+i)), "key", "codex")
		r.RequestedAt = time.Date(2026, 11, 1, hour, 15, 0, 0, time.UTC)
		ingest(t, s, r)
	}
	f, e = ParseFilter(url.Values{"start": {"2026-11-01"}, "end": {"2026-11-01"}, "bucket": {"hour"}}, time.Now(), "America/New_York")
	if e != nil {
		t.Fatal(e)
	}
	trend, e = s.Trend(f)
	if e != nil || len(trend) != 25 {
		t.Fatal("DST day must have 25 real hours", trend, e)
	}
	var used []Bucket
	for _, b := range trend {
		if b.Calls > 0 {
			used = append(used, b)
		}
	}
	if len(used) != 2 || used[0].At == used[1].At {
		t.Fatal("DST repeated hours were merged", used)
	}
}

func TestConcurrentDeliveryAndReplay(t *testing.T) {
	s, _ := testStore(t)
	var wg sync.WaitGroup
	for i := 0; i < 40; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			r := sample(string(rune('a'+i%10)), "key", "codex")
			if _, e := s.Ingest(r); e != nil {
				t.Error(e)
			}
		}(i)
	}
	wg.Wait()
	total, e := s.Summary(window(t))
	if e != nil || total.Calls != 10 || total.Total != 1500 {
		t.Fatal(total, e)
	}
}

func TestFilterRejectsUnsafeAndInvalidValues(t *testing.T) {
	for _, q := range []url.Values{{"start": {"bad"}}, {"timezone": {"not-a-zone"}}, {"limit": {"0"}}, {"offset": {"-1"}}, {"bucket": {"injection"}}, {"status": {"whatever"}}, {"kind": {"whatever"}}, {"start": {"2025-01-01"}, "end": {"2026-12-01"}}} {
		if _, e := ParseFilter(q, time.Now(), "UTC"); e == nil {
			t.Fatal("accepted invalid query", q)
		}
	}
	s, _ := testStore(t)
	f := window(t)
	f.Client = "' OR 1=1 --"
	sum, e := s.Summary(f)
	if e != nil || sum.Calls != 0 {
		t.Fatal("query binding failed", sum, e)
	}
}

func TestAutoFillKeyNamesPreservesRemarksAndConfiguration(t *testing.T) {
	s, _ := testStore(t)
	keys := []KeyInput{{Key: "synthetic-named", Name: "plugin edit"}, {Key: "synthetic-unnamed"}, {Key: "synthetic-unrelated"}}
	if err := s.SyncKeys(keys); err != nil {
		t.Fatal(err)
	}
	r := sample("before-fill", keys[1].Key, "codex")
	ingest(t, s, r)
	remarks := []KeyInput{{Key: keys[0].Key, Name: "browser name"}, {Key: keys[1].Key, Name: "browser remark"}}
	for _, wantChanged := range []bool{true, false} {
		changed, err := s.FillKeyNames(remarks)
		if err != nil || changed != wantChanged {
			t.Fatal(changed, err)
		}
	}
	groups, err := s.Groups(window(t), "clients")
	if err != nil || len(groups) != 3 {
		t.Fatal(len(groups), err)
	}
	expected := map[string]string{
		s.ClientID(keys[0].Key, "", true): "plugin edit",
		s.ClientID(keys[1].Key, "", true): "browser remark",
		s.ClientID(keys[2].Key, "", true): "未命名 Key",
	}
	for _, group := range groups {
		if !group.Configured || group.Name != expected[group.ID] {
			t.Fatal(group)
		}
		if group.ID == s.ClientID(keys[1].Key, "", true) && (group.Calls != 1 || group.Total != 150) {
			t.Fatal(group)
		}
	}
}
