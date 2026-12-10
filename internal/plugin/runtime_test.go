package plugin

import (
	"encoding/base64"
	"encoding/csv"
	"encoding/json"
	"net/url"
	"path/filepath"
	"strings"
	"testing"
)

func testRuntime(t *testing.T) *Runtime {
	t.Helper()
	r := &Runtime{}
	if err := r.Configure(filepath.Join(t.TempDir(), "stats.sqlite"), "Asia/Shanghai", 0); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(r.Close)
	return r
}
func decode(t *testing.T, raw []byte) map[string]any {
	t.Helper()
	var m map[string]any
	if err := json.Unmarshal(raw, &m); err != nil {
		t.Fatal(err)
	}
	return m
}

func TestNativeRPCRegistrationAndRouteContract(t *testing.T) {
	r := testRuntime(t)
	payload, _ := json.Marshal(map[string]any{"schema_version": 11, "config_yaml": []byte("database_path: " + r.path + "\ntimezone: Asia/Shanghai\n")})
	result := decode(t, r.Call("plugin.register", payload))
	if result["ok"] != true {
		t.Fatal(result)
	}
	p := result["result"].(map[string]any)
	metadata := p["metadata"].(map[string]any)
	for _, field := range []string{"Name", "Version", "Author", "GitHubRepository", "Logo"} {
		if metadata[field] == nil || metadata[field] == "" {
			t.Fatalf("host requires metadata %s", field)
		}
	}
	if p["schema_version"] != float64(6) {
		t.Fatal(p)
	}
	caps := p["capabilities"].(map[string]any)
	if caps["usage_plugin"] != true || caps["management_api"] != true {
		t.Fatal(caps)
	}
	reg := decode(t, r.Call("management.register", []byte(`{"BasePath":"/v0/management","ResourceBasePath":"/v0/resource/plugins/client-usage"}`)))
	if reg["ok"] != true {
		t.Fatal(reg)
	}
	resp := r.Handle(Request{Method: "GET", Path: "/v0/resource/plugins/client-usage/dashboard"})
	if resp.StatusCode != 200 || strings.Contains(string(resp.Body), "__CPA_BOOT__") {
		t.Fatal("dashboard boot injection failed")
	}
}

func TestPublicResourceIsOnlyStaticShell(t *testing.T) {
	r := testRuntime(t)
	req := Request{Method: "GET", Path: "/v0/resource/plugins/client-usage/dashboard"}
	resp := r.Handle(req)
	body := string(resp.Body)
	if strings.Contains(body, "identity_secret") || strings.Contains(body, "sk-actual-private") {
		t.Fatal("resource leaked data")
	}
	if resp.Headers.Get("Cache-Control") != "no-store" {
		t.Fatal(resp.Headers)
	}
	if r.Handle(Request{Method: "POST", Path: req.Path}).StatusCode != 404 {
		t.Fatal("resource accepts POST")
	}
}

func TestManagementWireBodyAndValidation(t *testing.T) {
	r := testRuntime(t)
	if got := r.Handle(Request{Method: "POST", Path: "/v0/management/plugins/client-usage/keys/rename"}); got.StatusCode != 404 {
		t.Fatalf("removed local rename endpoint returned %d", got.StatusCode)
	}
	payload, _ := json.Marshal(Request{Method: "POST", Path: "/v0/management/plugins/client-usage/keys/sync", Body: []byte(`{"keys":[{"key":"sk-actual-private","name":"超超"}]}`)})
	env := decode(t, r.Call("management.handle", payload))
	if env["ok"] != true {
		t.Fatal(env)
	}
	resp := env["result"].(map[string]any)
	if resp["StatusCode"] != float64(200) {
		t.Fatal(resp)
	}
	raw, err := base64.StdEncoding.DecodeString(resp["Body"].(string))
	if err != nil || !strings.Contains(string(raw), "true") {
		t.Fatal(string(raw), err)
	}
	bad := r.Handle(Request{Method: "GET", Path: "/v0/management/plugins/client-usage/report", Query: url.Values{"start": {"x"}}})
	if bad.StatusCode != 400 {
		t.Fatal(bad)
	}
	if r.Handle(Request{Method: "GET", Path: "/another-plugin/report"}).StatusCode != 404 {
		t.Fatal("wrong route accepted")
	}
}

func TestCSVEscapesFormulaAndLifecycleErrors(t *testing.T) {
	if csvSafe(" =HYPERLINK(\"bad\")")[0] != '\'' {
		t.Fatal("formula injection")
	}
	r := testRuntime(t)
	env := decode(t, r.Call("usage.handle", []byte(`{"RequestID":"bad"}`)))
	if env["ok"] != false {
		t.Fatal(env)
	}
	env = decode(t, r.Call("usage.handle", []byte(`{"RequestedAt":"invalid-time"}`)))
	if env["ok"] != false || r.Store().Health()["ingest_errors_since_start"] != int64(2) {
		t.Fatal("invalid and malformed callbacks must both appear in health")
	}
	env = decode(t, r.Call("plugin.register", []byte(`{"schema_version":1}`)))
	if env["ok"] != false {
		t.Fatal("old schema accepted")
	}
}

func TestCSVGroupsExecutionsWithoutRequestDetails(t *testing.T) {
	r := testRuntime(t)
	for _, raw := range []string{
		`{"RequestID":"synthetic-second","APIKey":"sk-sample-client","Provider":"codex","RequestedAt":"2026-12-06T01:00:00Z","Latency":1000000000,"Stream":true,"TTFT":300000000,"Failed":true,"Failure":{"StatusCode":500},"Detail":{"TotalTokens":100}}`,
		`{"RequestID":"synthetic-first","APIKey":"sk-sample-client","Provider":"codex","RequestedAt":"2026-12-06T01:01:00Z","Latency":2000000000,"Detail":{"TotalTokens":50}}`,
	} {
		if reply := decode(t, r.Call("usage.handle", []byte(raw))); reply["ok"] != true {
			t.Fatal(reply)
		}
	}
	response := r.Handle(Request{Method: "GET", Path: "/v0/management/plugins/client-usage/export", Query: url.Values{"start": {"2026-12-06"}, "end": {"2026-12-06"}}})
	csvText := strings.TrimPrefix(string(response.Body), "\ufeff")
	rows, err := csv.NewReader(strings.NewReader(csvText)).ReadAll()
	if err != nil || len(rows) != 2 || rows[1][6] != "2" || rows[1][7] != "1" || rows[1][13] != "150" || rows[1][14] != "1500.000000" || rows[1][15] != "300.000000" {
		t.Fatal(rows, err)
	}
	if strings.Contains(csvText, "synthetic-first") || strings.Contains(csvText, "synthetic-second") {
		t.Fatal("CSV exposed execution identifiers")
	}
}

func TestAccountingQualityInReportEventsAndCSV(t *testing.T) {
	r := testRuntime(t)
	for _, raw := range []string{
		`{"RequestID":"partial","APIKey":"synthetic-quality-client","Provider":"codex","RequestedAt":"2026-12-06T02:00:00Z","Detail":{"InputTokens":100,"OutputTokens":50}}`,
		`{"RequestID":"legacy-cache","APIKey":"synthetic-quality-client","Provider":"claude","RequestedAt":"2026-12-06T01:00:00Z","Detail":{"InputTokens":100,"OutputTokens":50,"CachedTokens":40,"CacheCreationTokens":40,"TotalTokens":190}}`,
	} {
		if reply := decode(t, r.Call("usage.handle", []byte(raw))); reply["ok"] != true {
			t.Fatal(reply)
		}
	}
	query := url.Values{"start": {"2026-12-06"}, "end": {"2026-12-06"}}
	report := r.Handle(Request{Method: "GET", Path: "/v0/management/plugins/client-usage/report", Query: query})
	if report.StatusCode != 200 {
		t.Fatal(report.StatusCode, string(report.Body))
	}
	value := decode(t, report.Body)
	totals := value["totals"].(map[string]any)
	if value["counting"] != "usage records" || totals["incomplete_usage"] != float64(1) || totals["uncertain_cache_read"] != float64(1) || totals["total"] != float64(190) {
		t.Fatal(value)
	}
	response := r.Handle(Request{Method: "GET", Path: "/v0/management/plugins/client-usage/events", Query: query})
	events := decode(t, response.Body)["items"].([]any)
	if len(events) != 2 || events[1].(map[string]any)["incomplete_usage"] != float64(1) || events[0].(map[string]any)["uncertain_cache_read"] != float64(1) {
		t.Fatal(events)
	}
	export := r.Handle(Request{Method: "GET", Path: "/v0/management/plugins/client-usage/export", Query: query})
	rows, err := csv.NewReader(strings.NewReader(strings.TrimPrefix(string(export.Body), "\ufeff"))).ReadAll()
	if err != nil || len(rows) != 3 || rows[2][17] != "1" || rows[2][18] != "0" || rows[1][17] != "0" || rows[1][18] != "1" {
		t.Fatal(rows, err)
	}
}

func TestAccountSyncUsesOfficialAuthIndexField(t *testing.T) {
	r := testRuntime(t)
	event := `{"RequestID":"index-only","APIKey":"synthetic-index-client","Provider":"codex","AuthIndex":"stable-index","RequestedAt":"2026-12-06T01:00:00Z","Detail":{"TotalTokens":150}}`
	if reply := decode(t, r.Call("usage.handle", []byte(event))); reply["ok"] != true {
		t.Fatal(reply)
	}
	r.Host = func(method string, payload []byte) ([]byte, error) {
		if method != "host.auth.list" {
			t.Fatalf("unexpected callback %s", method)
		}
		return []byte(`{"ok":true,"result":{"files":[{"id":"credential-id","auth_index":"stable-index","provider":"codex","label":"Synthetic account label"}]}}`), nil
	}
	response := r.Handle(Request{Method: "POST", Path: "/v0/management/plugins/client-usage/accounts/sync"})
	if response.StatusCode != 200 {
		t.Fatal(response.StatusCode, string(response.Body))
	}
	response = r.Handle(Request{Method: "GET", Path: "/v0/management/plugins/client-usage/report", Query: url.Values{"start": {"2026-12-06"}, "end": {"2026-12-06"}}})
	accounts := decode(t, response.Body)["accounts"].([]any)
	if len(accounts) != 1 || accounts[0].(map[string]any)["name"] != "Synthetic account label" {
		t.Fatalf("account label was not synced: %+v", accounts)
	}
}

func TestClearRequiresExplicitConfirmationAndClearsHistory(t *testing.T) {
	r := testRuntime(t)
	event := []byte(`{"RequestID":"clear-runtime-event","APIKey":"synthetic-client","IsNativeKey":true,"Provider":"codex","RequestedAt":"2026-12-06T01:00:00Z","Detail":{"TotalTokens":150}}`)
	if decode(t, r.Call("usage.handle", event))["ok"] != true {
		t.Fatal("seed failed")
	}
	path := "/v0/management/plugins/client-usage/data/clear"
	for _, body := range []string{"", `{}`, `{"confirm":"wrong"}`} {
		if resp := r.Handle(Request{Method: "POST", Path: path, Body: []byte(body)}); resp.StatusCode != 400 {
			t.Fatal(resp.StatusCode)
		}
	}
	if resp := r.Handle(Request{Method: "GET", Path: path}); resp.StatusCode != 404 {
		t.Fatal(resp.StatusCode)
	}
	resp := r.Handle(Request{Method: "POST", Path: path, Body: []byte(`{"confirm":"clear-history"}`)})
	if resp.StatusCode != 200 || decode(t, resp.Body)["deleted_records"] != float64(1) {
		t.Fatal(resp.StatusCode, string(resp.Body))
	}
}
