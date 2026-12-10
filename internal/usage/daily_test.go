package usage

import (
	"context"
	"fmt"
	"net/url"
	"path/filepath"
	"reflect"
	"testing"
	"time"
)

func TestDailyMigrationPreservesAllStatisticsAndDropsExecutionRows(t *testing.T) {
	legacy, path := testStore(t)
	start := time.Date(2026, 12, 4, 16, 0, 0, 0, time.UTC) // Shanghai midnight
	zone, err := time.LoadLocation("Asia/Shanghai")
	if err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 80; i++ {
		r := sample(fmt.Sprintf("migration-%d", i), "synthetic-migration-client", "codex")
		r.RequestedAt = start.Add(time.Duration(i) * time.Hour)
		if i%3 == 0 {
			r.Provider = "gemini"
			r.Model = "gemini-pro"
		}
		if i%4 == 0 {
			r.Failed = true
			r.Failure.StatusCode = 429
		}
		if i%8 == 0 {
			r.Detail.TotalTokens = 0
		}
		if i%3 == 0 {
			r.Stream = false
		}
		ingest(t, legacy, r)
	}
	keys := []KeyInput{{Key: "synthetic-migration-client", Name: "Preserved remark"}}
	if err = legacy.SyncKeys(keys); err != nil {
		t.Fatal(err)
	}
	base := window(t)
	filters := []Filter{base}
	for _, value := range []string{"codex", "gemini"} {
		f := base
		f.Provider = value
		filters = append(filters, f)
	}
	filtered := base
	filtered.Status = "failed"
	filtered.FailureBucket = "429"
	filters = append(filters, filtered)
	expected := make([]Totals, len(filters))
	for i, f := range filters {
		expected[i], err = legacy.Summary(f)
		if err != nil {
			t.Fatal(err)
		}
	}
	expectedTrend, err := legacy.Trend(base)
	if err != nil {
		t.Fatal(err)
	}
	id := legacy.ClientID(keys[0].Key, "", true)
	if err = legacy.Close(); err != nil {
		t.Fatal(err)
	}

	compact, err := OpenDaily(path, zone)
	if err != nil {
		t.Fatal(err)
	}
	defer compact.Close()
	for i, f := range filters {
		actual, e := compact.Summary(f)
		if e != nil || !reflect.DeepEqual(actual, expected[i]) {
			t.Fatalf("filter %d: %+v / %+v: %v", i, actual, expected[i], e)
		}
	}
	actualTrend, err := compact.Trend(base)
	if err != nil || !reflect.DeepEqual(actualTrend, expectedTrend) {
		t.Fatalf("trend differs: %v", err)
	}
	groups, err := compact.Groups(base, "clients")
	if err != nil || len(groups) != 1 || groups[0].ID != id || groups[0].Name != "Preserved remark" {
		t.Fatal(groups, err)
	}
	var rawTables, groupsCount int
	if err = compact.db.QueryRow("SELECT COUNT(*) FROM sqlite_master WHERE name='events'").Scan(&rawTables); err != nil || rawTables != 0 {
		t.Fatal(rawTables, err)
	}
	if err = compact.db.QueryRow("SELECT COUNT(*) FROM daily_usage").Scan(&groupsCount); err != nil || groupsCount >= 80 {
		t.Fatal(groupsCount, err)
	}
}

func TestDailyStoreDedupClearAndPersistence(t *testing.T) {
	path := filepath.Join(t.TempDir(), "daily.sqlite")
	s, err := OpenDaily(path, time.UTC)
	if err != nil {
		t.Fatal(err)
	}
	cutoff := time.Date(2026, 12, 6, 2, 0, 0, 0, time.UTC)
	s.clock = func() time.Time { return cutoff.Add(-time.Second) }
	r := sample("one", "synthetic-daily-client", "codex")
	r.RequestedAt = cutoff.Add(-time.Second)
	ingest(t, s, r)
	alias := r
	alias.RequestID = "two"
	alias.Alias = "private-request-alias"
	ingest(t, s, alias)
	if n, err := s.clearBefore(cutoff); err != nil || n != 2 {
		t.Fatal(n, err)
	}
	if n, err := s.clearBefore(cutoff); err != nil || n != 0 {
		t.Fatal(n, err)
	}
	if err = s.Close(); err != nil {
		t.Fatal(err)
	}
	s, err = OpenDaily(path, time.UTC)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	if ok, err := s.Ingest(alias); ok || err != nil {
		t.Fatal(ok, err)
	}
	s.clock = func() time.Time { return cutoff.Add(time.Minute) }
	r.RequestID = "new"
	r.RequestedAt = cutoff.Add(time.Second)
	ingest(t, s, r)
	if ok, err := s.Ingest(r); ok || err != nil {
		t.Fatal(ok, err)
	}
	// Advance the arrival clock and submit a late, unique event. Slow
	// upstream requests must count even when their start time is old.
	s.clock = func() time.Time { return time.Date(2026, 12, 10, 10, 0, 0, 0, time.UTC) }
	next := r
	next.RequestID = "late-but-unique"
	next.RequestedAt = cutoff.Add(time.Second)
	ingest(t, s, next)
	got, err := s.Summary(window(t))
	if err != nil || got.Calls != 2 || got.Total != 300 {
		t.Fatal(got, err)
	}
	var fingerprints int
	if err = s.db.QueryRow("SELECT COUNT(*) FROM recent_executions").Scan(&fingerprints); err != nil || fingerprints != 1 {
		t.Fatal(fingerprints, err)
	}
}

func TestDailyFilterRequiresCalendarDatesAndStoredZone(t *testing.T) {
	for _, q := range []url.Values{{"start": {"2026-12-06T01:00:00Z"}}, {"timezone": {"Asia/Shanghai"}}} {
		if _, err := ParseDailyFilter(q, time.Now(), "UTC"); err == nil {
			t.Fatal(q)
		}
	}
	f, err := ParseDailyFilter(url.Values{"start": {"2026-12-06"}, "end": {"2026-12-06"}, "bucket": {"hour"}}, time.Now(), "UTC")
	if err != nil || f.Bucket != "day" || f.End.Sub(f.Start) != 24*time.Hour {
		t.Fatal(f, err)
	}
}

func TestDailyReportAcrossSkippedMidnight(t *testing.T) {
	zone, err := time.LoadLocation("America/Santiago")
	if err != nil {
		t.Fatal(err)
	}
	s, err := OpenDaily(filepath.Join(t.TempDir(), "daily.sqlite"), zone)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	now := time.Date(2025, 9, 7, 12, 0, 0, 0, zone)
	r := sample("spring-transition", "synthetic-client", "codex")
	r.RequestedAt = now
	ingest(t, s, r)
	for _, tc := range []struct {
		start, end, first, last string
		days                    int
	}{
		{"2025-09-07", "2025-09-07", "2025-09-07", "2025-09-07", 1},
		{"2025-09-06", "2025-09-07", "2025-09-06", "2025-09-07", 2},
		{"", "", "2025-09-01", "2025-09-07", 7},
	} {
		f, err := ParseDailyFilter(url.Values{"start": {tc.start}, "end": {tc.end}}, now, zone.String())
		if err != nil {
			t.Fatal(err)
		}
		trend, err := s.Trend(f)
		if err != nil || len(trend) != tc.days || trend[0].At != tc.first || trend[len(trend)-1].At != tc.last || trend[len(trend)-1].Total != 150 {
			t.Errorf("range %s..%s: %+v, %v", tc.start, tc.end, trend, err)
		}
	}
}

func TestDailyRetentionBoundsWriterBatchAndCountsExecutions(t *testing.T) {
	s, err := OpenDaily(filepath.Join(t.TempDir(), "retention.sqlite"), time.UTC)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	day := time.Date(2026, 3, 1, 12, 0, 0, 0, time.UTC)
	for i := 0; i <= retentionBatch; i++ {
		r := sample(fmt.Sprintf("old-%d", i), "synthetic-client", "codex")
		r.Model = fmt.Sprintf("model-%04d", i)
		r.RequestedAt = day
		ingest(t, s, r)
		r.RequestID += "-second"
		ingest(t, s, r)
	}
	cutoff := day.AddDate(0, 0, 1)
	r := sample("within-retention", "synthetic-client", "codex")
	r.RequestedAt = cutoff
	ingest(t, s, r)
	n, more, err := s.pruneBatch(context.Background(), cutoff)
	if err != nil || n != 2*retentionBatch || !more {
		t.Fatal(n, more, err)
	}
	s.pruneExpired(context.Background(), cutoff)
	var remaining int64
	if err := s.db.QueryRow("SELECT SUM(calls) FROM daily_usage").Scan(&remaining); err != nil || remaining != 1 || s.retention.pruned.Load() != 2 {
		t.Fatal(remaining, s.retention.pruned.Load(), err)
	}
}

func TestMigrationAttributesBothRepeatedMidnightHoursToLocalDay(t *testing.T) {
	legacy, path := testStore(t)
	zone, err := time.LoadLocation("Asia/Amman")
	if err != nil {
		t.Fatal(err)
	}
	// Midnight occurred twice. A migration that starts at Go's chosen
	// midnight (the later one here) drops or misattributes the first hour.
	for i, stamp := range []string{"2020-10-29T23:30:00+03:00", "2020-10-30T00:30:00+03:00", "2020-10-30T00:30:00+02:00"} {
		r := sample(fmt.Sprintf("fold-%d", i), "synthetic-client", "codex")
		r.RequestedAt, err = time.Parse(time.RFC3339, stamp)
		if err != nil {
			t.Fatal(err)
		}
		ingest(t, legacy, r)
	}
	if err = legacy.Close(); err != nil {
		t.Fatal(err)
	}
	s, err := OpenDaily(path, zone)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	f, err := ParseDailyFilter(url.Values{"start": {"2020-10-30"}, "end": {"2020-10-30"}}, time.Now(), zone.String())
	if err != nil {
		t.Fatal(err)
	}
	total, err := s.Summary(f)
	if err != nil || total.Calls != 2 || total.Total != 300 {
		t.Fatal(total, err)
	}
}

func TestExpiredLateRecordCannotRestorePrunedHistory(t *testing.T) {
	zone, err := time.LoadLocation("Asia/Shanghai")
	if err != nil {
		t.Fatal(err)
	}
	s, err := OpenDaily(filepath.Join(t.TempDir(), "late.sqlite"), zone)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	now := time.Date(2026, 12, 8, 0, 30, 0, 0, zone)
	s.clock = func() time.Time { return now }
	s.retention.days.Store(1)
	expired := sample("expired-late", "synthetic-client", "codex")
	expired.RequestedAt = time.Date(2026, 12, 7, 0, 0, 0, 0, zone).Add(-time.Nanosecond)
	ok, err := s.Ingest(expired)
	if err != nil || ok || s.Health()["ignored_expired_since_start"] != int64(1) {
		t.Fatal(ok, err, s.Health())
	}
	current := expired
	current.RequestID = "in-retention"
	current.RequestedAt = expired.RequestedAt.Add(time.Nanosecond)
	ingest(t, s, current)
	f, err := ParseDailyFilter(nil, now, zone.String())
	if err != nil {
		t.Fatal(err)
	}
	got, err := s.Summary(f)
	if err != nil || got.Calls != 1 || got.Total != 150 {
		t.Fatal(got, err)
	}
}

func TestDailyAccountingAcrossFilters(t *testing.T) {
	zone, err := time.LoadLocation("Asia/Shanghai")
	if err != nil {
		t.Fatal(err)
	}
	s, err := OpenDaily(filepath.Join(t.TempDir(), "totals.sqlite"), zone)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()

	// Callbacks reuse a model name, a client key and an auth ID across providers.
	// The first two callbacks also share a daily bucket and the same parent trace.
	midnight := time.Date(2026, 12, 7, 0, 0, 0, 0, zone)
	generation, nonGeneration := true, false
	var zero int64
	records := []Record{
		{RequestID: "a", APIKey: "key-a", Provider: "codex", AuthID: "one", Detail: Detail{InputTokens: 10, OutputTokens: 4, TotalTokens: 14, CacheReadTokens: &zero, CachedTokens: 2, ReasoningTokens: 2}},
		{RequestID: "b", APIKey: "key-a", Provider: "codex", AuthID: "one", Detail: Detail{InputTokens: 21, OutputTokens: 9, TotalTokens: 30, CachedTokens: 3, ReasoningTokens: 4}},
		{RequestID: "c", APIKey: "key-a", Provider: "codex", AuthID: "two", Failed: true},
		{RequestID: "d", APIKey: "key-b", Provider: "gemini", AuthID: "one", Detail: Detail{InputTokens: 30, OutputTokens: 10, TotalTokens: 48, ReasoningTokens: 8, CachedTokens: 7}},
		{RequestID: "e", APIKey: "key-b", Provider: "codex", AuthID: "one", Generate: &nonGeneration, Failed: true, Detail: Detail{InputTokens: 5, CachedTokens: 2, CacheCreationTokens: 3}},
		{RequestID: "f", Provider: "gemini", Generate: &generation, Detail: Detail{TotalTokens: 17}},
	}
	records[2].Failure.StatusCode = 429
	records[4].Failure.StatusCode = 503
	for i := range records {
		r := &records[i]
		r.Model = "shared-model"
		r.TraceID = "shared-trace"
		r.IsNativeKey = r.APIKey != ""
		r.RequestedAt = midnight.Add(time.Duration(i-2) * time.Minute)
		r.Stream = i < 2
		r.Latency = time.Duration(i+1) * time.Millisecond
		r.TTFT = time.Duration(i+1) * time.Millisecond
		ingest(t, s, *r)
		if ok, err := s.Ingest(*r); ok || err != nil {
			t.Fatal("replay", i, ok, err)
		}
	}
	if err := s.SyncAccounts([]AccountInput{{ID: "one", Provider: "codex", Label: "primary"}}); err != nil {
		t.Fatal(err)
	}
	accountGroups, err := s.Groups(window(t), "accounts")
	if err != nil {
		t.Fatal(err)
	}
	var primary string
	for _, g := range accountGroups {
		if g.Name == "primary" {
			primary = g.ID
		}
	}
	if primary == "" {
		t.Fatal("missing labelled Codex account")
	}

	// Each expected tuple is calculated from the callbacks above, independently of SQL.
	type counters struct{ calls, failed, input, output, reasoning, read, write, total, missing, partial, uncertain int64 }
	for _, tc := range []struct {
		name  string
		query url.Values
		want  counters
	}{
		{"all", url.Values{"kind": {"all"}}, counters{6, 2, 66, 23, 14, 12, 3, 109, 1, 1, 1}},
		{"generation", nil, counters{5, 1, 61, 23, 14, 10, 0, 109, 1, 0, 0}},
		{"before midnight", url.Values{"end": {"2026-12-06"}}, counters{2, 0, 31, 13, 6, 3, 0, 44, 0, 0, 0}},
		{"after midnight", url.Values{"start": {"2026-12-07"}, "kind": {"all"}}, counters{4, 2, 35, 10, 8, 9, 3, 65, 1, 1, 1}},
		{"client, model and account", url.Values{"client": {s.ClientID("key-a", "", true)}, "model": {"shared-model"}, "account": {primary}}, counters{2, 0, 31, 13, 6, 3, 0, 44, 0, 0, 0}},
		{"shared model other provider", url.Values{"provider": {"gemini"}, "model": {"shared-model"}, "status": {"success"}}, counters{2, 0, 30, 10, 8, 7, 0, 65, 0, 0, 0}},
		{"unattributed", url.Values{"client": {"unattributed"}}, counters{calls: 1, total: 17}},
		{"generation failure", url.Values{"status": {"failed"}, "failure_bucket": {"429"}}, counters{calls: 1, failed: 1, missing: 1}},
		{"non-generation failure", url.Values{"kind": {"count"}, "failure_bucket": {"5xx"}}, counters{1, 1, 5, 0, 0, 2, 3, 0, 0, 1, 1}},
		{"wrong account", url.Values{"account": {primary}, "provider": {"gemini"}}, counters{}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			q := tc.query
			if q == nil {
				q = url.Values{}
			}
			if !q.Has("start") {
				q.Set("start", "2026-12-06")
			}
			if !q.Has("end") {
				q.Set("end", "2026-12-07")
			}
			f, err := ParseDailyFilter(q, midnight, zone.String())
			if err != nil {
				t.Fatal(err)
			}
			got, err := s.Summary(f)
			actual := counters{got.Calls, got.Failures, got.Input, got.Output, got.Reasoning, got.CacheRead, got.CacheWrite, got.Total, got.MissingUsage, got.IncompleteUsage, got.UncertainCacheRead}
			if err != nil || actual != tc.want {
				t.Fatalf("summary %+v, want %+v (%v)", actual, tc.want, err)
			}
			if tc.name == "all" && (got.AvgLatency == nil || *got.AvgLatency != 3.5 || got.AvgTTFT == nil || *got.AvgTTFT != 1.5) {
				t.Fatal("incorrect weighted averages", got)
			}
			buckets, err := s.Trend(f)
			if err != nil {
				t.Fatal(err)
			}
			var trend counters
			for _, b := range buckets {
				trend.calls += b.Calls
				trend.failed += b.Failed
				trend.input += b.Input
				trend.output += b.Output
				trend.reasoning += b.Reasoning
				trend.read += b.CacheRead
				trend.write += b.CacheWrite
				trend.total += b.Total
			}
			wantTrend := tc.want
			wantTrend.missing, wantTrend.partial, wantTrend.uncertain = 0, 0, 0
			if trend != wantTrend {
				t.Fatalf("trend %+v, want %+v", trend, wantTrend)
			}
		})
	}
}
