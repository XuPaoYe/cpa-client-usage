package usage

import (
	"database/sql"
	"encoding/json"
	"path/filepath"
	"testing"
)

func TestCacheReadHonorsExplicitZero(t *testing.T) {
	s, _ := testStore(t)
	r := sample("claude-create-only", "synthetic-accounting-client", "claude")
	r.Detail = Detail{}
	if err := json.Unmarshal([]byte(`{"InputTokens":100,"OutputTokens":50,"CachedTokens":40,"CacheReadTokens":0,"CacheCreationTokens":40,"TotalTokens":190}`), &r.Detail); err != nil {
		t.Fatal(err)
	}
	ingest(t, s, r)
	got, err := s.Summary(window(t))
	if err != nil || got.CacheRead != 0 || got.CacheWrite != 40 || got.Total != 190 {
		t.Fatalf("cache creation must not become cache reads: %+v %v", got, err)
	}
}

func TestNegativeExplicitCacheReadIsRejected(t *testing.T) {
	s, _ := testStore(t)
	r := sample("invalid-read", "synthetic-accounting-client", "claude")
	negative := int64(-1)
	r.Detail.CacheReadTokens = &negative
	if inserted, err := s.Ingest(r); err == nil || inserted {
		t.Fatal("negative reported cache read accepted", inserted, err)
	}
}

func TestPartialUsageIsFlagged(t *testing.T) {
	s, _ := testStore(t)
	r := sample("partial", "synthetic-accounting-client", "codex")
	r.Detail.TotalTokens = 0
	ingest(t, s, r)
	got, err := s.Summary(window(t))
	if err != nil {
		t.Fatal(err)
	}
	if got.IncompleteUsage != 1 || got.Total != 0 || got.MissingUsage != 0 {
		t.Fatalf("partial usage must stay distinct from missing usage and known totals: %+v", got)
	}
	for _, dimension := range []string{"clients", "providers", "models", "accounts"} {
		groups, err := s.Groups(window(t), dimension)
		if err != nil || len(groups) != 1 || groups[0].IncompleteUsage != 1 {
			t.Fatalf("%s: incomplete usage was hidden: %+v %v", dimension, groups, err)
		}
	}
	events, _, err := s.Events(window(t))
	if err != nil || len(events) != 1 || !events[0].IncompleteUsage || events[0].MissingUsage {
		t.Fatalf("event lost partial-usage state: %+v %v", events, err)
	}
}

func TestCacheReadPresenceAndLegacyCompatibility(t *testing.T) {
	for _, tc := range []struct {
		name, detail string
		read, write  int64
		uncertain    bool
	}{
		{"reported zero", `{"CachedTokens":40,"CacheReadTokens":0,"CacheCreationTokens":40,"TotalTokens":190}`, 0, 40, false},
		{"reported read and write", `{"CachedTokens":99,"CacheReadTokens":30,"CacheCreationTokens":40,"TotalTokens":220}`, 30, 40, false},
		{"legacy cache read", `{"CachedTokens":30,"TotalTokens":150}`, 30, 0, false},
		{"ambiguous legacy cache", `{"CachedTokens":40,"CacheCreationTokens":40,"TotalTokens":190}`, 40, 40, true},
		{"null legacy field", `{"CachedTokens":30,"CacheReadTokens":null,"TotalTokens":150}`, 30, 0, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			s, _ := testStore(t)
			r := sample(tc.name, "synthetic-accounting-client", "claude")
			r.Detail = Detail{}
			if err := json.Unmarshal([]byte(tc.detail), &r.Detail); err != nil {
				t.Fatal(err)
			}
			ingest(t, s, r)
			got, err := s.Summary(window(t))
			wantUncertain := int64(0)
			if tc.uncertain {
				wantUncertain = 1
			}
			if err != nil || got.CacheRead != tc.read || got.CacheWrite != tc.write || got.UncertainCacheRead != wantUncertain {
				t.Fatalf("cache field presence was lost: %+v %v", got, err)
			}
			events, _, err := s.Events(window(t))
			if err != nil || len(events) != 1 || events[0].UncertainCacheRead != tc.uncertain {
				t.Fatalf("event uncertainty: %+v %v", events, err)
			}
		})
	}
}

func TestV1MigrationPreservesLedgerAndMarksAmbiguousCache(t *testing.T) {
	path := filepath.Join(t.TempDir(), "upgrade.sqlite")
	s, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	r := sample("old-cache", "synthetic-migration-client", "claude")
	r.Detail = Detail{InputTokens: 100, OutputTokens: 50, CachedTokens: 40, CacheCreationTokens: 40, TotalTokens: 190}
	ingest(t, s, r)
	id := s.ClientID(r.APIKey, "", true)
	if _, err = s.FillKeyNames([]KeyInput{{Key: r.APIKey, Name: "preserved remark"}}); err != nil {
		t.Fatal(err)
	}
	if err = s.Close(); err != nil {
		t.Fatal(err)
	}
	// Removing the sole additive column recreates the published v1 schema.
	legacy, err := sql.Open("sqlite3", path)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = legacy.Exec(`ALTER TABLE events DROP COLUMN cache_read_reported; PRAGMA user_version=1;`); err != nil {
		t.Fatal(err)
	}
	if err = legacy.Close(); err != nil {
		t.Fatal(err)
	}
	for attempt := 0; attempt < 2; attempt++ {
		upgraded, err := Open(path)
		if err != nil {
			t.Fatal(err)
		}
		if upgraded.ClientID(r.APIKey, "", true) != id {
			t.Fatal("migration changed client identity")
		}
		got, err := upgraded.Summary(window(t))
		if err != nil || got.Calls != 1 || got.Total != 190 || got.CacheRead != 40 || got.UncertainCacheRead != 1 {
			t.Fatalf("migration rewrote or hid historical data: %+v %v", got, err)
		}
		groups, err := upgraded.Groups(window(t), "clients")
		if err != nil || len(groups) != 1 || groups[0].Name != "preserved remark" || groups[0].UncertainCacheRead != 1 {
			t.Fatal(groups, err)
		}
		if inserted, err := upgraded.Ingest(r); err != nil || inserted {
			t.Fatal("migration broke replay deduplication", inserted, err)
		}
		var check string
		if err = upgraded.db.QueryRow("PRAGMA integrity_check").Scan(&check); err != nil || check != "ok" {
			t.Fatal(check, err)
		}
		if err = upgraded.Close(); err != nil {
			t.Fatal(err)
		}
	}
}

func TestFailedCommitRollsBackAndCanBeRetried(t *testing.T) {
	s, _ := testStore(t)
	if _, err := s.db.Exec(`CREATE TRIGGER fail_event BEFORE INSERT ON events BEGIN SELECT RAISE(ABORT,'synthetic write failure'); END;`); err != nil {
		t.Fatal(err)
	}
	r := sample("retry-after-failure", "synthetic-retry-client", "codex")
	if inserted, err := s.Ingest(r); err == nil || inserted {
		t.Fatal("failed write was accepted", inserted, err)
	}
	for _, table := range []string{"events", "clients", "accounts"} {
		var count int
		if err := s.db.QueryRow("SELECT COUNT(*) FROM " + table).Scan(&count); err != nil || count != 0 {
			t.Fatal("partial transaction", table, count, err)
		}
	}
	if _, err := s.db.Exec("DROP TRIGGER fail_event"); err != nil {
		t.Fatal(err)
	}
	ingest(t, s, r)
	if inserted, err := s.Ingest(r); err != nil || inserted {
		t.Fatal("retry was counted twice", inserted, err)
	}
	got, err := s.Summary(window(t))
	if err != nil || got.Calls != 1 || got.Total != 150 || s.Health()["ingest_errors_since_start"] != int64(1) {
		t.Fatal(got, err, s.Health())
	}
}

func TestAccountLabelsRespectProviderAndUnknownIdentity(t *testing.T) {
	s, _ := testStore(t)
	for _, provider := range []string{"codex", "gemini"} {
		r := sample(provider, "synthetic-account-client", provider)
		r.AuthID = ""
		r.AuthIndex = "shared-index"
		ingest(t, s, r)
	}
	unknown := sample("unknown-account", "synthetic-account-client", "codex")
	unknown.AuthID = ""
	unknown.AuthIndex = ""
	ingest(t, s, unknown)
	if err := s.SyncAccounts([]AccountInput{{ID: "credential-id", AuthIndex: "shared-index", Provider: "codex", Label: "synced label"}, {Provider: "codex", Label: "must not label unknown"}}); err != nil {
		t.Fatal(err)
	}
	groups, err := s.Groups(window(t), "accounts")
	if err != nil || len(groups) != 3 {
		t.Fatal(groups, err)
	}
	named, unnamed := 0, 0
	for _, group := range groups {
		if group.Name == "synced label" {
			named++
		}
		if group.Name == "未归属账号" {
			unnamed++
		}
		if group.Name == "must not label unknown" {
			t.Fatal("unknown identity acquired a label")
		}
	}
	if named != 1 || unnamed != 1 {
		t.Fatalf("account scope changed: %+v", groups)
	}
}
