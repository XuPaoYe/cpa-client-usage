package plugin

import (
	"bytes"
	"encoding/csv"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"
	_ "time/tzdata"

	"cpa-client-usage/internal/usage"
	"cpa-client-usage/web"
	"gopkg.in/yaml.v3"
)

const ID = "client-usage"
const Version = "0.1.30"
const LogoURL = "https://raw.githubusercontent.com/XuPaoYe/cpa-client-usage/main/assets/logo.png"

var RepositoryURL = "https://github.com/XuPaoYe/cpa-client-usage"

type HostCall func(string, []byte) ([]byte, error)
type Runtime struct {
	mu                             sync.RWMutex
	store                          *usage.Store
	path, timezone, base, resource string
	Host                           HostCall
}
type Config struct {
	DatabasePath  string `yaml:"database_path"`
	Timezone      string `yaml:"timezone"`
	RetentionDays int    `yaml:"retention_days"`
}
type Request struct {
	Method, Path   string
	Headers        http.Header
	Query          url.Values
	Body           []byte
	HostCallbackID string `json:"host_callback_id"`
}
type Response struct {
	StatusCode int
	Headers    http.Header
	Body       []byte
}
type lifecycle struct {
	ConfigYAML    []byte `json:"config_yaml"`
	SchemaVersion int    `json:"schema_version"`
}
type envelope struct {
	OK     bool `json:"ok"`
	Result any  `json:"result,omitempty"`
	Error  any  `json:"error,omitempty"`
}

func (r *Runtime) Close() {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.store != nil {
		_ = r.store.Close()
		r.store = nil
	}
}
func (r *Runtime) Store() *usage.Store { r.mu.RLock(); defer r.mu.RUnlock(); return r.store }
func (r *Runtime) Configure(path, timezone string, retentionDays int) error {
	if retentionDays < 0 || retentionDays > 36500 {
		return errors.New("retention_days must be between 0 and 36500")
	}
	if path == "" {
		path = "./data/client-usage.sqlite"
	}
	if timezone == "" {
		timezone = "Asia/Shanghai"
	}
	zone, err := time.LoadLocation(timezone)
	if err != nil {
		return errors.New("invalid timezone")
	}
	abs, err := filepath.Abs(path)
	if err != nil {
		return err
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.store != nil && r.path == abs {
		r.store.ConfigureRetention(retentionDays)
		return nil
	}
	s, err := usage.OpenDaily(abs, zone)
	if err != nil {
		return errors.New("cannot open statistics database; check path and permissions")
	}
	if r.store != nil {
		_ = r.store.Close()
	}
	r.store = s
	s.ConfigureRetention(retentionDays)
	r.path = abs
	r.timezone = s.Timezone()
	return nil
}

func (r *Runtime) Call(method string, raw []byte) (out []byte) {
	defer func() {
		if recover() != nil {
			out, _ = json.Marshal(envelope{OK: false, Error: map[string]string{"code": "internal_error", "message": "statistics plugin failed"}})
		}
	}()
	result, err := r.dispatch(method, raw)
	e := envelope{OK: err == nil, Result: result}
	if err != nil {
		e.Result = nil
		e.Error = map[string]string{"code": "plugin_error", "message": err.Error()}
	}
	out, _ = json.Marshal(e)
	return
}

func (r *Runtime) dispatch(method string, raw []byte) (any, error) {
	switch method {
	case "plugin.register", "plugin.reconfigure":
		var req lifecycle
		if err := json.Unmarshal(raw, &req); err != nil {
			return nil, errors.New("invalid lifecycle request")
		}
		if req.SchemaVersion < 6 {
			return nil, errors.New("requires CPA plugin schema 6 or later")
		}
		var cfg Config
		if err := yaml.Unmarshal(req.ConfigYAML, &cfg); err != nil {
			return nil, errors.New("invalid plugin YAML")
		}
		if err := r.Configure(cfg.DatabasePath, cfg.Timezone, cfg.RetentionDays); err != nil {
			return nil, err
		}
		fields := []map[string]any{
			{"Name": "database_path", "Type": "string", "Default": "./data/client-usage.sqlite", "Description": "统计数据库路径；改动后使用新数据库，请保留原文件"},
			{"Name": "timezone", "Type": "string", "Default": "Asia/Shanghai", "Description": "新数据库按此时区汇总（IANA）；已有数据库使用原分组时区"},
			{"Name": "retention_days", "Type": "integer", "Default": 0, "Description": "汇总保留天数，0 保留全部；正数定期清理较早的每日汇总"},
		}
		return map[string]any{"schema_version": 6, "metadata": map[string]any{"Name": "CPA Client Usage", "Version": Version, "Author": "XuPaoYe", "GitHubRepository": RepositoryURL, "Logo": LogoURL, "ConfigFields": fields}, "capabilities": map[string]bool{"usage_plugin": true, "management_api": true}}, nil
	case "plugin.quiesce":
		return map[string]any{}, nil
	case "plugin.shutdown":
		r.Close()
		return map[string]any{}, nil
	case "management.register":
		var req struct{ BasePath, ResourceBasePath string }
		if err := json.Unmarshal(raw, &req); err != nil {
			return nil, err
		}
		if req.BasePath == "" || req.ResourceBasePath == "" {
			return nil, errors.New("missing host route prefixes")
		}
		r.mu.Lock()
		r.base = strings.TrimRight(req.BasePath, "/") + "/plugins/" + ID
		r.resource = strings.TrimRight(req.ResourceBasePath, "/")
		base, resource := r.base, r.resource
		r.mu.Unlock()
		routes := []any{}
		for _, p := range []string{"health", "report", "events", "export"} {
			routes = append(routes, map[string]string{"Method": "GET", "Path": base + "/" + p})
		}
		for _, p := range []string{"keys/sync", "keys/names/fill", "accounts/sync", "data/clear"} {
			routes = append(routes, map[string]string{"Method": "POST", "Path": base + "/" + p})
		}
		return map[string]any{"routes": routes, "resources": []any{map[string]string{"Path": resource + "/dashboard", "Menu": "用量统计", "Description": "按客户端 Key、供应商、模型和账号查看 Token 与用量记录"}}}, nil
	case "usage.handle":
		r.mu.RLock()
		defer r.mu.RUnlock()
		if r.store == nil {
			return nil, errors.New("plugin not configured")
		}
		if err := r.store.IngestJSON(raw); err != nil {
			return nil, errors.New("usage record could not be committed; inspect plugin health")
		}
		return map[string]any{}, nil
	case "management.handle":
		var req Request
		if err := json.Unmarshal(raw, &req); err != nil {
			return nil, errors.New("invalid management request")
		}
		return r.Handle(req), nil
	default:
		return nil, errors.New("unsupported method")
	}
}

func jsonResponse(status int, v any) Response {
	b, _ := json.Marshal(v)
	return Response{status, http.Header{"Content-Type": {"application/json; charset=utf-8"}, "Cache-Control": {"no-store"}, "X-Content-Type-Options": {"nosniff"}}, b}
}
func errorResponse(status int, message string) Response {
	return jsonResponse(status, map[string]string{"error": message})
}

func (r *Runtime) Handle(req Request) Response {
	r.mu.RLock()
	defer r.mu.RUnlock()
	base, resource := r.base, r.resource
	if base == "" {
		base = "/v0/management/plugins/" + ID
	}
	if resource == "" {
		resource = "/v0/resource/plugins/" + ID
	}
	if req.Path == resource+"/dashboard" && req.Method == "GET" {
		boot, _ := json.Marshal(map[string]any{"api": base, "timezone": r.timezone, "version": Version})
		body := bytes.ReplaceAll(web.Dashboard, []byte("__CPA_BOOT__"), boot)
		return Response{200, http.Header{"Content-Type": {"text/html; charset=utf-8"}, "Cache-Control": {"no-store"}, "X-Content-Type-Options": {"nosniff"}, "Referrer-Policy": {"no-referrer"}, "Content-Security-Policy": {"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; connect-src 'self'; base-uri 'none'; form-action 'none'"}}, body}
	}
	if !strings.HasPrefix(req.Path, base+"/") {
		return errorResponse(404, "not found")
	}
	if r.store == nil {
		return errorResponse(503, "statistics database unavailable")
	}
	path := strings.TrimPrefix(req.Path, base+"/")
	if req.Method == "POST" {
		if len(req.Body) > 2*1024*1024 {
			return errorResponse(413, "request too large")
		}
		switch path {
		case "data/clear":
			var input struct {
				Confirm string `json:"confirm"`
			}
			if json.Unmarshal(req.Body, &input) != nil || input.Confirm != "clear-history" {
				return errorResponse(400, "请明确确认清空全部历史统计")
			}
			removed, err := r.store.Clear()
			if err != nil {
				return errorResponse(500, "清空失败，请检查数据库状态后重试")
			}
			return jsonResponse(200, map[string]any{"ok": true, "deleted_records": removed})
		case "keys/sync", "keys/names/fill":
			var p struct {
				Keys []usage.KeyInput `json:"keys"`
			}
			if err := json.Unmarshal(req.Body, &p); err != nil || p.Keys == nil {
				return errorResponse(400, "invalid keys")
			}
			if path == "keys/names/fill" {
				changed, err := r.store.FillKeyNames(p.Keys)
				if err != nil {
					return errorResponse(400, "could not import key names")
				}
				return jsonResponse(200, map[string]bool{"changed": changed})
			}
			if err := r.store.SyncKeys(p.Keys); err != nil {
				return errorResponse(400, "could not sync keys")
			}
			return jsonResponse(200, map[string]bool{"ok": true})
		case "accounts/sync":
			if r.Host == nil {
				return errorResponse(501, "host callback unavailable")
			}
			payload, _ := json.Marshal(map[string]string{"host_callback_id": req.HostCallbackID})
			raw, err := r.Host("host.auth.list", payload)
			if err != nil {
				return errorResponse(502, "account metadata unavailable")
			}
			var e struct {
				OK     bool `json:"ok"`
				Result struct {
					Files []usage.AccountInput `json:"files"`
				} `json:"result"`
			}
			if json.Unmarshal(raw, &e) != nil || !e.OK {
				return errorResponse(502, "account metadata unavailable")
			}
			if err = r.store.SyncAccounts(e.Result.Files); err != nil {
				return errorResponse(500, "could not save account labels")
			}
			return jsonResponse(200, map[string]bool{"ok": true})
		default:
			return errorResponse(404, "not found")
		}
	}
	if req.Method != "GET" {
		return errorResponse(405, "method not allowed")
	}
	if path == "health" {
		h := r.store.Health()
		h["timezone"] = r.timezone
		return jsonResponse(200, h)
	}
	f, err := usage.ParseDailyFilter(req.Query, time.Now(), r.timezone)
	if err != nil {
		return errorResponse(400, err.Error())
	}
	view, closeSnapshot, err := r.store.Snapshot()
	if err != nil {
		return errorResponse(503, "无法读取统计数据库")
	}
	defer closeSnapshot()
	switch path {
	case "report":
		switch req.Query.Get("section") {
		case "quality":
			quality, e := view.Quality(f)
			if e != nil {
				return errorResponse(500, "无法查询质量分析")
			}
			return jsonResponse(200, quality)
		case "client_models":
			if f.Client == "" {
				return errorResponse(400, "请选择客户端 Key")
			}
			models, e := view.TopClientModels(f)
			if e != nil {
				return errorResponse(500, "无法查询客户端模型用量")
			}
			return jsonResponse(200, models)
		case "":
		default:
			return errorResponse(400, "invalid report section")
		}
		totals, e := view.Summary(f)
		if e != nil {
			return errorResponse(500, "could not query totals")
		}
		data := map[string]any{"totals": totals, "timezone": f.Timezone, "start": f.Start.Format(time.RFC3339), "end_exclusive": f.End.Format(time.RFC3339), "counting": "usage records", "health": r.store.Health()}
		dimensions := []string{"clients", "providers", "models", "accounts"}
		groups := make(map[string][]usage.Group, len(dimensions))
		for _, dim := range dimensions {
			g, e := view.Groups(f, dim)
			if e != nil {
				return errorResponse(500, "could not query breakdown")
			}
			data[dim] = g
			groups[dim] = g
		}
		trend, e := view.Trend(f)
		if e != nil {
			return errorResponse(500, "could not query trend")
		}
		data["trend"] = trend
		// Options come from the same time/kind window, without dimension filters.
		options := f
		options.Client = ""
		options.Provider = ""
		options.Model = ""
		options.Account = ""
		options.Status = ""
		options.FailureBucket = ""
		choices := groups
		if options != f {
			choices = make(map[string][]usage.Group, len(dimensions))
			for _, dim := range dimensions {
				g, e := view.Groups(options, dim)
				if e != nil {
					return errorResponse(500, "could not query filters")
				}
				choices[dim] = g
			}
		}
		data["options"] = choices
		return jsonResponse(200, data)
	case "events":
		events, total, e := view.DailyRows(f)
		if e != nil {
			return errorResponse(500, "could not query events")
		}
		return jsonResponse(200, map[string]any{"items": events, "total": total, "limit": f.Limit, "offset": f.Offset})
	case "export":
		f.Limit = 10001
		f.Offset = 0
		events, total, e := view.DailyRows(f)
		if e != nil {
			return errorResponse(500, "could not export events")
		}
		if total > 10000 {
			return errorResponse(413, "超过 10,000 行汇总，请缩小日期范围或增加筛选后导出")
		}
		var buf bytes.Buffer
		buf.Write([]byte{0xef, 0xbb, 0xbf})
		w := csv.NewWriter(&buf)
		_ = w.Write([]string{"日期", "客户端备注", "脱敏 Key", "供应商", "模型", "账号", "用量记录", "失败记录", "输入 Token", "输出 Token", "推理 Token", "缓存读取 Token", "缓存创建 Token", "总 Token", "平均耗时 ms", "流式平均首字延迟 ms", "用量缺失记录", "用量不完整记录", "缓存读取待核对记录"})
		for _, row := range events {
			latency, ttft := "", ""
			if row.AvgLatency != nil {
				latency = csvDuration(*row.AvgLatency)
			}
			if row.AvgTTFT != nil {
				ttft = csvDuration(*row.AvgTTFT)
			}
			_ = w.Write([]string{row.Day, csvSafe(row.Client), csvSafe(row.Masked), csvSafe(row.Provider), csvSafe(row.Model), csvSafe(row.Account),
				fmt.Sprint(row.Calls), fmt.Sprint(row.Failures), fmt.Sprint(row.Input), fmt.Sprint(row.Output), fmt.Sprint(row.Reasoning),
				fmt.Sprint(row.CacheRead), fmt.Sprint(row.CacheWrite), fmt.Sprint(row.Total), latency, ttft,
				fmt.Sprint(row.MissingUsage), fmt.Sprint(row.IncompleteUsage), fmt.Sprint(row.UncertainCacheRead)})
		}
		w.Flush()
		return Response{200, http.Header{"Content-Type": {"text/csv; charset=utf-8"}, "Content-Disposition": {"attachment; filename=client-usage.csv"}, "Cache-Control": {"no-store"}}, buf.Bytes()}
	default:
		return errorResponse(404, "not found")
	}
}

func csvDuration(ms float64) string {
	if ms <= 0 {
		return ""
	}
	return strconv.FormatFloat(ms, 'f', 6, 64)
}

func csvSafe(s string) string {
	trimmed := strings.TrimSpace(s)
	if trimmed != "" && strings.ContainsAny(trimmed[:1], "=+-@\t\r") {
		return "'" + s
	}
	return s
}
