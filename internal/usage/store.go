package usage

import (
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	_ "github.com/mattn/go-sqlite3"
)

type Store struct {
	*ReadView
	db                 *sql.DB
	reader             *sql.DB
	secret             []byte
	mu                 sync.Mutex
	errors             atomic.Int64
	accepted           atomic.Int64
	duplicates         atomic.Int64
	clearedBefore      atomic.Int64
	ignoredBeforeClear atomic.Int64
	ignoredExpired     atomic.Int64
	opened             time.Time
	retention          retentionWorker
	dailyZone          *time.Location
	replayFloor        int64
	clock              func() time.Time
}

type queryRunner interface {
	Query(string, ...any) (*sql.Rows, error)
	QueryRow(string, ...any) *sql.Row
}

// ReadView runs report queries on the reader pool or within one read transaction.
type ReadView struct {
	db    queryRunner
	daily bool
}

func sqliteFileURL(path string) *url.URL {
	// A drive-letter path needs a leading slash so SQLite sees an empty URI authority.
	if !strings.HasPrefix(path, "/") {
		path = "/" + path
	}
	return &url.URL{Scheme: "file", Path: path}
}

func Open(path string) (*Store, error) { return open(path, nil) }

// OpenDaily opens the compact history used by the plugin and migrates earlier databases.
func OpenDaily(path string, zone *time.Location) (*Store, error) { return open(path, zone) }
func (s *Store) Timezone() string                                { return s.dailyZone.String() }
func open(path string, zone *time.Location) (*Store, error) {
	abs, err := filepath.Abs(path)
	if err != nil {
		return nil, err
	}
	if err = os.MkdirAll(filepath.Dir(abs), 0700); err != nil {
		return nil, err
	}
	// Create before opening SQLite to set private Unix permissions. Windows inherits the directory ACL.
	file, err := os.OpenFile(abs, os.O_CREATE|os.O_RDWR, 0600)
	if err != nil {
		return nil, err
	}
	_ = file.Close()
	if err = os.Chmod(abs, 0600); err != nil {
		return nil, err
	}
	u := sqliteFileURL(filepath.ToSlash(abs))
	q := u.Query()
	q.Set("_busy_timeout", "5000")
	q.Set("_journal_mode", "WAL")
	q.Set("_synchronous", "FULL")
	q.Set("_foreign_keys", "on")
	u.RawQuery = q.Encode()
	db, err := sql.Open("sqlite3", u.String())
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(1)
	s := &Store{db: db, opened: time.Now().UTC(), clock: time.Now}
	if zone == nil {
		err = s.migrate()
	} else {
		var converted bool
		converted, err = s.migrateDaily(zone)
		if err == nil && converted {
			// A failed VACUUM leaves the committed statistics valid and old pages reusable.
			_, _ = db.Exec("VACUUM")
			_, _ = db.Exec("PRAGMA wal_checkpoint(TRUNCATE)")
		}
	}
	if err != nil {
		_ = db.Close()
		return nil, err
	}
	if err = s.prepareAccounts(); err != nil {
		_ = db.Close()
		return nil, err
	}
	readerURL := *u
	readerQuery := readerURL.Query()
	readerQuery.Set("mode", "ro")
	readerQuery.Set("_query_only", "true")
	readerQuery.Del("_journal_mode")
	readerQuery.Del("_synchronous")
	readerURL.RawQuery = readerQuery.Encode()
	reader, err := sql.Open("sqlite3", readerURL.String())
	if err != nil {
		_ = db.Close()
		return nil, err
	}
	reader.SetMaxOpenConns(4)
	if err = reader.Ping(); err != nil {
		_ = reader.Close()
		_ = db.Close()
		return nil, err
	}
	s.reader = reader
	s.ReadView = &ReadView{db: reader, daily: zone != nil}
	return s, nil
}

func (s *Store) migrate() error {
	var version int
	if err := s.db.QueryRow("PRAGMA user_version").Scan(&version); err != nil {
		return err
	}
	if version > 2 {
		return errors.New("database created by a newer plugin version")
	}
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	_, err = tx.Exec(`CREATE TABLE IF NOT EXISTS metadata(key TEXT PRIMARY KEY,value BLOB NOT NULL);
CREATE TABLE IF NOT EXISTS clients(id TEXT PRIMARY KEY,name TEXT NOT NULL DEFAULT '',masked TEXT NOT NULL,native INTEGER NOT NULL,configured INTEGER NOT NULL DEFAULT 0,first_seen INTEGER NOT NULL,last_seen INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS accounts(id TEXT PRIMARY KEY,name TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS events(id TEXT PRIMARY KEY,trace_id TEXT NOT NULL,at INTEGER NOT NULL,client_id TEXT NOT NULL,provider TEXT NOT NULL,executor TEXT NOT NULL,model TEXT NOT NULL,alias TEXT NOT NULL,response_model TEXT NOT NULL,account_id TEXT NOT NULL,auth_type TEXT NOT NULL,generate INTEGER NOT NULL,stream INTEGER NOT NULL,failed INTEGER NOT NULL,status INTEGER NOT NULL,latency_ms REAL NOT NULL,ttft_ms REAL NOT NULL,input INTEGER NOT NULL,output INTEGER NOT NULL,reasoning INTEGER NOT NULL,cache_read INTEGER NOT NULL,cache_write INTEGER NOT NULL,total INTEGER NOT NULL,missing_usage INTEGER NOT NULL,FOREIGN KEY(client_id) REFERENCES clients(id),FOREIGN KEY(account_id) REFERENCES accounts(id));
CREATE INDEX IF NOT EXISTS events_at ON events(at);
CREATE INDEX IF NOT EXISTS events_client_at ON events(client_id,at);
CREATE INDEX IF NOT EXISTS events_provider_at ON events(provider,at);
CREATE INDEX IF NOT EXISTS events_account_at ON events(account_id,at);`)
	if err != nil {
		return err
	}
	if version < 2 {
		// Historical rows lack the original field-presence information. Preserve
		// their values and expose potentially ambiguous cache reads in reports.
		if _, err = tx.Exec(`ALTER TABLE events ADD COLUMN cache_read_reported INTEGER NOT NULL DEFAULT 0;
PRAGMA user_version=2;`); err != nil {
			return err
		}
	}
	var secret []byte
	err = tx.QueryRow("SELECT value FROM metadata WHERE key='identity_secret'").Scan(&secret)
	if errors.Is(err, sql.ErrNoRows) {
		secret = make([]byte, 32)
		if _, err = rand.Read(secret); err != nil {
			return err
		}
		_, err = tx.Exec("INSERT INTO metadata(key,value) VALUES('identity_secret',?)", secret)
	}
	if err != nil {
		return err
	}
	if len(secret) != 32 {
		return errors.New("invalid database identity secret")
	}
	var cutoff int64
	if err = tx.QueryRow("SELECT value FROM metadata WHERE key='cleared_before'").Scan(&cutoff); err != nil && !errors.Is(err, sql.ErrNoRows) {
		return err
	}
	if cutoff < 0 {
		return errors.New("invalid history reset boundary")
	}
	s.clearedBefore.Store(cutoff)
	s.secret = secret
	return tx.Commit()
}

func (s *Store) Close() error {
	s.ConfigureRetention(0)
	s.mu.Lock()
	defer s.mu.Unlock()
	return errors.Join(s.reader.Close(), s.db.Close())
}
func (s *Store) fingerprint(parts ...string) string {
	h := hmac.New(sha256.New, s.secret)
	for _, p := range parts {
		fmt.Fprintf(h, "%d:", len(p))
		_, _ = h.Write([]byte(p))
	}
	return hex.EncodeToString(h.Sum(nil))
}
func (s *Store) ClientID(key, provider string, native bool) string {
	if key == "" {
		return "unattributed"
	}
	ns := "plugin:" + provider
	if native {
		ns = "native"
	}
	return s.fingerprint("client", ns, key)
}
func MaskKey(key string) string {
	r := []rune(key)
	if len(r) < 12 {
		return "••••••••"
	}
	return string(r[:3]) + "••••••" + string(r[len(r)-3:])
}

// IngestJSON counts decoding failures alongside rejected or uncommitted records.
func (s *Store) IngestJSON(raw []byte) error {
	var record Record
	if err := json.Unmarshal(raw, &record); err != nil {
		s.errors.Add(1)
		return errors.New("invalid usage event")
	}
	_, err := s.Ingest(record)
	return err
}

func (s *Store) Ingest(r Record) (inserted bool, err error) {
	defer func() {
		if err != nil {
			s.errors.Add(1)
		}
	}()
	if strings.TrimSpace(r.RequestID) == "" || len(r.RequestID) > 200 {
		return false, errors.New("missing or invalid execution RequestID")
	}
	if r.RequestedAt.IsZero() {
		return false, errors.New("missing RequestedAt")
	}
	cacheRead := r.Detail.CachedTokens
	cacheReadReported := r.Detail.CacheReadTokens != nil
	if cacheReadReported {
		cacheRead = *r.Detail.CacheReadTokens
	}
	for _, v := range []int64{r.Detail.InputTokens, r.Detail.OutputTokens, r.Detail.ReasoningTokens, r.Detail.CachedTokens, cacheRead, r.Detail.CacheCreationTokens, r.Detail.TotalTokens} {
		if v < 0 || v > 1_000_000_000_000 {
			return false, errors.New("invalid token count")
		}
	}
	key := strings.TrimSpace(r.APIKey)
	client := s.ClientID(key, r.AccessProvider, r.IsNativeKey)
	masked := MaskKey(key)
	if key == "" {
		masked = "未归属 Key"
	}
	provider := clean(r.Provider, 120)
	if provider == "" {
		provider = "unknown"
	}
	model := clean(r.Model, 300)
	if model == "" {
		model = "unknown"
	}
	generate := r.Generate == nil || *r.Generate
	// TotalTokens is authoritative. Never add cache/reasoning subcategories to it.
	missing := r.Detail.TotalTokens == 0 && r.Detail.InputTokens == 0 && r.Detail.OutputTokens == 0 && r.Detail.ReasoningTokens == 0 && cacheRead == 0 && r.Detail.CacheCreationTokens == 0
	latency, ttft := float64(r.Latency)/float64(time.Millisecond), float64(r.TTFT)/float64(time.Millisecond)
	if latency < 0 {
		latency = 0
	}
	if ttft < 0 {
		ttft = 0
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if cutoff := s.clearedBefore.Load(); cutoff > 0 && r.RequestedAt.UnixNano() <= cutoff {
		s.ignoredBeforeClear.Add(1)
		return false, nil
	}

	var observedAt, recordDay time.Time
	if s.dailyZone != nil {
		observedAt = s.clock()
		recordDay = dayStart(r.RequestedAt, s.dailyZone)
		if days := s.retention.days.Load(); days > 0 && recordDay.Before(s.retentionCutoff(observedAt, int(days))) {
			s.ignoredExpired.Add(1)
			return false, nil
		}
	}

	tx, e := s.db.Begin()
	if e != nil {
		return false, e
	}
	defer tx.Rollback()
	_, e = tx.Exec(`INSERT INTO clients(id,masked,native,first_seen,last_seen) VALUES(?,?,?,?,?) ON CONFLICT(id) DO NOTHING`, client, masked, r.IsNativeKey, r.RequestedAt.UnixMilli(), r.RequestedAt.UnixMilli())
	if e != nil {
		return false, e
	}
	account, e := s.observeAccount(tx, provider, r.AuthID, r.AuthIndex)
	if e != nil {
		return false, e
	}
	if s.dailyZone != nil {
		at := r.RequestedAt.UnixMilli()
		result, e := tx.Exec("INSERT INTO recent_executions(id,at) VALUES(?,?) ON CONFLICT DO NOTHING", executionFingerprint(r.RequestID), observedAt.UnixMilli())
		if e != nil {
			return false, e
		}
		n, e := result.RowsAffected()
		if e != nil {
			return false, e
		}
		if n == 0 {
			s.duplicates.Add(1)
			return false, nil
		}
		effectiveTTFT := ttft
		if !r.Stream {
			effectiveTTFT = 0
		}
		_, e = tx.Exec(dailyUpsert, recordDay.UnixMilli(), client, provider, model, account, generate, r.Failed, statusClass(r.Failed, r.Failure.StatusCode), at,
			r.Detail.InputTokens, r.Detail.OutputTokens, r.Detail.ReasoningTokens, cacheRead, r.Detail.CacheCreationTokens, r.Detail.TotalTokens,
			missing, r.Detail.TotalTokens == 0 && !missing, !cacheReadReported && cacheRead > 0 && r.Detail.CacheCreationTokens > 0,
			latency, latency > 0, effectiveTTFT, effectiveTTFT > 0)
		if e != nil {
			return false, e
		}
		if e = touchClient(tx, client, at); e != nil {
			return false, e
		}
		floor, e := s.advanceReplayWindow(tx, observedAt)
		if e != nil {
			return false, e
		}
		if e = tx.Commit(); e != nil {
			return false, e
		}
		s.replayFloor = floor
		s.accepted.Add(1)
		return true, nil
	}
	result, e := tx.Exec(`INSERT INTO events(id,trace_id,at,client_id,provider,executor,model,alias,response_model,account_id,auth_type,generate,stream,failed,status,latency_ms,ttft_ms,input,output,reasoning,cache_read,cache_write,total,missing_usage,cache_read_reported) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO NOTHING`, r.RequestID, clean(r.TraceID, 100), r.RequestedAt.UnixMilli(), client, provider, clean(r.ExecutorType, 120), model, clean(r.Alias, 300), clean(r.ResponseModel, 300), account, clean(r.AuthType, 80), generate, r.Stream, r.Failed, r.Failure.StatusCode, latency, ttft, r.Detail.InputTokens, r.Detail.OutputTokens, r.Detail.ReasoningTokens, cacheRead, r.Detail.CacheCreationTokens, r.Detail.TotalTokens, missing, cacheReadReported)
	if e != nil {
		return false, e
	}
	n, e := result.RowsAffected()
	if e != nil {
		return false, e
	}
	if n > 0 {
		e = touchClient(tx, client, r.RequestedAt.UnixMilli())
		if e != nil {
			return false, e
		}
	}
	if e = tx.Commit(); e != nil {
		return false, e
	}
	if n > 0 {
		s.accepted.Add(1)
	} else {
		s.duplicates.Add(1)
	}
	return n > 0, nil
}

func touchClient(tx *sql.Tx, client string, at int64) error {
	_, err := tx.Exec("UPDATE clients SET first_seen=CASE WHEN first_seen=0 THEN ? ELSE MIN(first_seen,?) END,last_seen=MAX(last_seen,?) WHERE id=?", at, at, at, client)
	return err
}

type KeyInput struct {
	Key  string `json:"key"`
	Name string `json:"name"`
}

func (s *Store) SyncKeys(keys []KeyInput) error {
	_, err := s.syncKeys(keys, false)
	return err
}

// FillKeyNames imports browser remarks without replacing an existing name
// or changing the configuration state of unrelated clients.
func (s *Store) FillKeyNames(keys []KeyInput) (bool, error) {
	return s.syncKeys(keys, true)
}

func (s *Store) syncKeys(keys []KeyInput, fillOnly bool) (bool, error) {
	if len(keys) > 2000 {
		return false, errors.New("too many keys")
	}
	seen := map[string]bool{}
	for _, k := range keys {
		if strings.TrimSpace(k.Key) == "" || len(k.Key) > 4096 {
			return false, errors.New("invalid key")
		}
		id := s.ClientID(strings.TrimSpace(k.Key), "", true)
		if seen[id] {
			return false, errors.New("duplicate key")
		}
		seen[id] = true
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	tx, err := s.db.Begin()
	if err != nil {
		return false, err
	}
	defer tx.Rollback()
	conflict := "ON CONFLICT(id) DO UPDATE SET name=CASE WHEN excluded.name<>'' THEN excluded.name ELSE clients.name END,configured=1"
	if fillOnly {
		conflict = `ON CONFLICT(id) DO UPDATE SET name=CASE WHEN clients.name='' THEN excluded.name ELSE clients.name END,
			configured=1 WHERE clients.name='' OR clients.configured=0`
	} else if _, err = tx.Exec("UPDATE clients SET configured=0 WHERE native=1"); err != nil {
		return false, err
	}
	changed := false
	for _, k := range keys {
		key := strings.TrimSpace(k.Key)
		id := s.ClientID(key, "", true)
		name := clean(k.Name, 80)
		if fillOnly && name == "" {
			continue
		}
		result, err := tx.Exec(`INSERT INTO clients(id,name,masked,native,configured,first_seen,last_seen) VALUES(?,?,?,1,1,0,0) `+conflict, id, name, MaskKey(key))
		if err != nil {
			return false, err
		}
		n, err := result.RowsAffected()
		if err != nil {
			return false, err
		}
		changed = changed || n > 0
	}
	return changed, tx.Commit()
}

func (s *Store) Health() map[string]any {
	return map[string]any{
		"version": "0.1.31", "opened_at": s.opened.Format(time.RFC3339),
		"committed_since_start": s.accepted.Load(), "duplicates_since_start": s.duplicates.Load(),
		"ingest_errors_since_start": s.errors.Load(), "ignored_before_clear_since_start": s.ignoredBeforeClear.Load(), "storage": "SQLite WAL / synchronous FULL",
		"counting": "usage records", "quota_available": false,
		"retention_days": s.retention.days.Load(), "pruned_since_start": s.retention.pruned.Load(),
		"retention_errors_since_start": s.retention.errors.Load(), "ignored_expired_since_start": s.ignoredExpired.Load(),
	}
}

// Snapshot keeps related queries consistent while SQLite WAL permits concurrent writes.
func (s *Store) Snapshot() (*ReadView, func(), error) {
	tx, err := s.reader.BeginTx(context.Background(), &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return nil, nil, err
	}
	return &ReadView{db: tx, daily: s.ReadView.daily}, func() { _ = tx.Rollback() }, nil
}

func where(f Filter) (string, []any) {
	parts := []string{"e.at>=?", "e.at<?"}
	args := []any{f.Start.UnixMilli(), f.End.UnixMilli()}
	for _, p := range []struct{ column, value string }{{"client_id", f.Client}, {"provider", f.Provider}, {"model", f.Model}} {
		if p.value != "" {
			parts = append(parts, "e."+p.column+"=?")
			args = append(args, p.value)
		}
	}
	if f.Account != "" {
		parts = append(parts, accountFilter)
		args = append(args, f.Account)
	}
	if f.Status != "" {
		parts = append(parts, "e.failed=?")
		args = append(args, f.Status == "failed")
	}
	if f.FailureBucket != "" {
		parts = append(parts, "e.failed=1", failureBucketSQL+"=?")
		args = append(args, f.FailureBucket)
	}
	if f.Kind != "all" {
		parts = append(parts, "e.generate=?")
		args = append(args, f.Kind != "count")
	}
	return " WHERE " + strings.Join(parts, " AND "), args
}

const incompleteUsageSQL = `(e.total=0 AND (e.input>0 OR e.output>0 OR e.reasoning>0 OR e.cache_read>0 OR e.cache_write>0))`
const uncertainCacheReadSQL = `(e.cache_read_reported=0 AND e.cache_read>0 AND e.cache_write>0)`
const aggregate = `COUNT(*),COALESCE(SUM(e.failed),0),COALESCE(SUM(e.input),0),COALESCE(SUM(e.output),0),COALESCE(SUM(e.reasoning),0),COALESCE(SUM(e.cache_read),0),COALESCE(SUM(e.cache_write),0),COALESCE(SUM(e.total),0),COALESCE(SUM(e.missing_usage),0),COALESCE(SUM(` + incompleteUsageSQL + `),0),COALESCE(SUM(` + uncertainCacheReadSQL + `),0),AVG(CASE WHEN e.latency_ms>0 THEN e.latency_ms END),AVG(CASE WHEN e.stream=1 AND e.ttft_ms>0 THEN e.ttft_ms END)`

func totalsTargets(t *Totals) []any {
	return []any{&t.Calls, &t.Failures, &t.Input, &t.Output, &t.Reasoning, &t.CacheRead, &t.CacheWrite, &t.Total, &t.MissingUsage, &t.IncompleteUsage, &t.UncertainCacheRead, &t.AvgLatency, &t.AvgTTFT}
}
func (s *ReadView) source() string {
	if s.daily {
		return "daily_usage e"
	}
	return "events e"
}
func (s *ReadView) aggregate() string {
	if s.daily {
		return dailyAggregate
	}
	return aggregate
}
func (s *ReadView) Summary(f Filter) (Totals, error) {
	w, a := where(f)
	var t Totals
	err := s.db.QueryRow("SELECT "+s.aggregate()+" FROM "+s.source()+w, a...).Scan(totalsTargets(&t)...)
	return t, err
}

func (s *ReadView) Groups(f Filter, dimension string) ([]Group, error) {
	column := ""
	switch dimension {
	case "clients":
		column = "e.client_id"
	case "providers":
		column = "e.provider"
	case "models":
		column = "e.model"
	case "accounts":
		column = "a.id"
	default:
		return nil, errors.New("invalid dimension")
	}
	w, a := where(f)
	nameSQL := ""
	source := s.source()
	if dimension == "accounts" {
		nameSQL = ",a.name"
		source += accountJoin
	}
	last := "e.at"
	if s.daily {
		last = "e.last_at"
	}
	rows, err := s.db.Query("SELECT "+column+",MAX("+last+"),"+s.aggregate()+nameSQL+" FROM "+source+w+" GROUP BY "+column+" ORDER BY SUM(e.total) DESC,"+column, a...)
	if err != nil {
		return nil, err
	}
	groups := []Group{}
	for rows.Next() {
		var g Group
		var last int64
		targets := append([]any{&g.ID, &last}, totalsTargets(&g.Totals)...)
		if dimension == "accounts" {
			targets = append(targets, &g.Name)
		}
		if err = rows.Scan(targets...); err != nil {
			rows.Close()
			return nil, err
		}
		if dimension != "accounts" {
			g.Name = g.ID
		}
		g.LastUsed = time.UnixMilli(last).UTC().Format(time.RFC3339Nano)
		groups = append(groups, g)
	}
	err = rows.Err()
	rows.Close()
	if err != nil {
		return nil, err
	}
	if dimension == "clients" {
		meta, err := s.db.Query("SELECT id,name,masked,native,configured FROM clients ORDER BY first_seen,id")
		if err != nil {
			return nil, err
		}
		defer meta.Close()
		index := map[string]int{}
		for i, g := range groups {
			index[g.ID] = i
		}
		for meta.Next() {
			var id, name, masked string
			var native, configured bool
			if err = meta.Scan(&id, &name, &masked, &native, &configured); err != nil {
				return nil, err
			}
			i, ok := index[id]
			if !ok {
				if f.Client != "" && f.Client != id {
					continue
				}
				if !configured {
					continue
				}
				groups = append(groups, Group{ID: id})
				i = len(groups) - 1
			}
			groups[i].Name = name
			if name == "" {
				groups[i].Name = "未命名 Key"
			}
			groups[i].Masked = masked
			groups[i].Native = native
			groups[i].Configured = configured
		}
		if err = meta.Err(); err != nil {
			return nil, err
		}
	}
	return groups, nil
}

type Bucket struct {
	At                                                                    string `json:"at"`
	Calls, Failed, Input, Output, Reasoning, CacheRead, CacheWrite, Total int64
}

func (s *ReadView) Trend(f Filter) ([]Bucket, error) {
	w, a := where(f)
	// Aggregate on the UTC minute first, then map through the actual IANA zone in Go.
	// This supports DST and non-integer-hour offsets without SQLite timezone globals.
	statement := "SELECT (e.at/60000)*60000,COUNT(*),SUM(e.failed),SUM(e.input),SUM(e.output),SUM(e.reasoning),SUM(e.cache_read),SUM(e.cache_write),SUM(e.total) FROM events e" + w + " GROUP BY e.at/60000 ORDER BY e.at/60000"
	if s.daily {
		f.Bucket = "day"
		statement = "SELECT e.at,SUM(e.calls),SUM(e.failed*e.calls),SUM(e.input),SUM(e.output),SUM(e.reasoning),SUM(e.cache_read),SUM(e.cache_write),SUM(e.total) FROM daily_usage e" + w + " GROUP BY e.at ORDER BY e.at"
	}
	rows, err := s.db.Query(statement, a...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	loc, err := time.LoadLocation(f.Timezone)
	if err != nil {
		return nil, err
	}
	buckets := map[string]*Bucket{}
	for rows.Next() {
		var ms int64
		var b Bucket
		if err = rows.Scan(&ms, &b.Calls, &b.Failed, &b.Input, &b.Output, &b.Reasoning, &b.CacheRead, &b.CacheWrite, &b.Total); err != nil {
			return nil, err
		}
		t := time.UnixMilli(ms).In(loc)
		format := "2006-01-02"
		if f.Bucket == "hour" {
			format = "2006-01-02T15:00-07:00"
		}
		key := t.Format(format)
		old, ok := buckets[key]
		if !ok {
			old = &Bucket{At: key}
			buckets[key] = old
		}
		old.Calls += b.Calls
		old.Failed += b.Failed
		old.Input += b.Input
		old.Output += b.Output
		old.Reasoning += b.Reasoning
		old.CacheRead += b.CacheRead
		old.CacheWrite += b.CacheWrite
		old.Total += b.Total
	}
	if err = rows.Err(); err != nil {
		return nil, err
	}
	out := []Bucket{}
	start := f.Start.In(loc)
	if f.Bucket == "day" {
		start = dayStart(start, loc)
	}
	emitted := map[string]bool{}
	for at := start; at.Before(f.End); {
		format := "2006-01-02"
		if f.Bucket == "hour" {
			format = "2006-01-02T15:00-07:00"
		}
		key := at.Format(format)
		if !emitted[key] {
			if bucket, ok := buckets[key]; ok {
				out = append(out, *bucket)
			} else {
				out = append(out, Bucket{At: key})
			}
			emitted[key] = true
		}
		if f.Bucket == "day" {
			at = calendarDayOffset(at, 1, loc)
		} else {
			// Advance to the next local hour or offset transition, whichever
			// occurs first. Hour truncation can cross a half-hour DST boundary.
			next := at.Add(time.Hour - time.Duration(at.Minute())*time.Minute - time.Duration(at.Second())*time.Second - time.Duration(at.Nanosecond()))
			_, zoneEnd := at.ZoneBounds()
			if !zoneEnd.IsZero() && zoneEnd.After(at) && zoneEnd.Before(next) {
				next = zoneEnd
			}
			at = next
		}
	}
	return out, nil
}

func (s *ReadView) Events(f Filter) ([]Event, int64, error) {
	w, a := where(f)
	var count int64
	if err := s.db.QueryRow("SELECT COUNT(*) FROM events e"+w, a...).Scan(&count); err != nil {
		return nil, 0, err
	}
	args := append(append([]any{}, a...), f.Limit, f.Offset)
	rows, err := s.db.Query(`SELECT e.id,e.at,e.client_id,c.name,c.masked,e.provider,e.model,e.alias,e.response_model,a.name,e.failed,e.status,e.generate,e.stream,e.latency_ms,e.ttft_ms,e.input,e.output,e.reasoning,e.cache_read,e.cache_write,e.total,e.missing_usage,`+incompleteUsageSQL+`,`+uncertainCacheReadSQL+` FROM events e JOIN clients c ON c.id=e.client_id `+accountJoin+w+" ORDER BY e.at DESC,e.id DESC LIMIT ? OFFSET ?", args...)
	if err != nil {
		return nil, 0, err
	}
	defer rows.Close()
	events := []Event{}
	for rows.Next() {
		var e Event
		var at int64
		if err = rows.Scan(&e.ID, &at, &e.ClientID, &e.Client, &e.Masked, &e.Provider, &e.Model, &e.Alias, &e.ResponseModel, &e.Account, &e.Failed, &e.Status, &e.Generate, &e.Stream, &e.Latency, &e.TTFT, &e.Input, &e.Output, &e.Reasoning, &e.CacheRead, &e.CacheWrite, &e.Total, &e.MissingUsage, &e.IncompleteUsage, &e.UncertainCacheRead); err != nil {
			return nil, 0, err
		}
		e.Time = time.UnixMilli(at).UTC().Format(time.RFC3339Nano)
		if e.Client == "" {
			e.Client = "未命名 Key"
		}
		events = append(events, e)
	}
	return events, count, rows.Err()
}
