package usage

import (
	"context"
	"database/sql"
	"testing"
	"time"
)

func TestAverageLatencyExcludesMissingValues(t *testing.T) {
	s, _ := testStore(t)
	known := sample("known", "sk-example-average-123", "codex")
	known.Latency = time.Second
	ingest(t, s, known)
	missing := sample("missing", known.APIKey, "codex")
	missing.Latency = 0
	ingest(t, s, missing)
	for _, dimension := range []string{"", "clients", "providers", "models", "accounts"} {
		var result Totals
		var err error
		if dimension == "" {
			result, err = s.Summary(window(t))
		} else {
			var groups []Group
			groups, err = s.Groups(window(t), dimension)
			if len(groups) == 1 {
				result = groups[0].Totals
			}
		}
		if err != nil || result.Calls != 2 || result.AvgLatency == nil || *result.AvgLatency != 1000 {
			t.Fatalf("%s: average must use measured samples: %+v %v", dimension, result, err)
		}
	}
	empty := window(t)
	empty.Client = "not-present"
	result, err := s.Summary(empty)
	if err != nil || result.AvgLatency != nil {
		t.Fatalf("empty average must be unknown: %+v %v", result, err)
	}
	missingOnly := window(t)
	missingOnly.Provider = "gemini"
	only := sample("missing-only", known.APIKey, "gemini")
	only.Latency = 0
	ingest(t, s, only)
	result, err = s.Summary(missingOnly)
	if err != nil || result.Calls != 1 || result.AvgLatency != nil {
		t.Fatalf("unmeasured average must be unknown: %+v %v", result, err)
	}
}

func TestSnapshotAllowsWritesWithoutChangingItsResults(t *testing.T) {
	s, _ := testStore(t)
	ingest(t, s, sample("before", "sk-reader-test-123", "codex"))
	view, closeView, err := s.Snapshot()
	if err != nil {
		t.Fatal(err)
	}
	defer closeView()
	before, err := view.Summary(window(t))
	if err != nil || before.Calls != 1 {
		t.Fatal(before, err)
	}
	done := make(chan error, 1)
	go func() {
		_, err := s.Ingest(sample("during", "sk-reader-test-123", "codex"))
		done <- err
	}()
	select {
	case err := <-done:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("open report snapshot blocked ingestion")
	}
	stable, err := view.Summary(window(t))
	if err != nil || stable.Calls != 1 {
		t.Fatalf("snapshot changed after concurrent write: %+v %v", stable, err)
	}
	current, err := s.Summary(window(t))
	if err != nil || current.Calls != 2 {
		t.Fatalf("fresh reader missed committed event: %+v %v", current, err)
	}
	if _, err := view.db.(*sql.Tx).Exec("DELETE FROM events"); err == nil {
		t.Fatal("read snapshot allowed writes")
	}
}

func TestRetentionBoundaryAndMetadataSurviveCleanup(t *testing.T) {
	s, _ := testStore(t)
	cutoff := time.Date(2026, 12, 5, 0, 0, 0, 0, time.UTC)
	for i, at := range []time.Time{cutoff.Add(-time.Millisecond), cutoff, cutoff.Add(time.Millisecond)} {
		record := sample(string(rune('a'+i)), "sk-retention-test-123", "codex")
		record.RequestedAt = at
		ingest(t, s, record)
	}
	if _, err := s.FillKeyNames([]KeyInput{{Key: "sk-retention-test-123", Name: "saved name"}}); err != nil {
		t.Fatal(err)
	}
	s.pruneExpired(context.Background(), cutoff)
	got, err := s.Summary(window(t))
	if err != nil || got.Calls != 2 || s.retention.pruned.Load() != 1 {
		t.Fatal(got, err)
	}
	groups, err := s.Groups(window(t), "clients")
	if err != nil || len(groups) != 1 || groups[0].Name != "saved name" {
		t.Fatal(groups, err)
	}
	s.ConfigureRetention(0)
	s.ConfigureRetention(0)
	s.ConfigureRetention(36500)
	s.ConfigureRetention(0)
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	s.pruneExpired(ctx, cutoff.AddDate(0, 0, 1))
	if s.retention.errors.Load() != 0 {
		t.Fatal("cancellation counted as cleanup failure")
	}
}
