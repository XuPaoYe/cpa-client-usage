<img src="assets/logo.svg" width="88" height="88" alt="CPA Client Usage logo">

# CPA Client Usage

A [CLIProxyAPI](https://github.com/router-for-me/CLIProxyAPI) plugin for **API key usage analytics and token tracking**. See which client keys use the most tokens, which models they call, and how usage changes over time.

[中文说明：API Key 用量统计与 Token 排行](README_CN.md) · [Download](https://github.com/XuPaoYe/cpa-client-usage/releases/latest)

The native plugin aggregates the official CPA usage feed by calendar day in SQLite and serves a dashboard inside the management center. Filter by client key, provider, model, account, date, and outcome. The dashboard includes token and record trends, provider share, client rankings, average latency and streaming time to first token, HTTP failure groups, and CSV export.

The dashboard follows the CPA panel’s light, white, dark, or system theme without reloading. The date calendar follows the CPAMC theme and dropdown styling, with keyboard navigation, inclusive range limits, and viewport-aware positioning.

## Install

In the CPA management panel, open **Plugins → Store**, search for **`client-usage`**, and select the entry by **XuPaoYe**.

For manual installation, download the archive matching the **CPA server's** platform from [Releases](https://github.com/XuPaoYe/cpa-client-usage/releases). Release packages are available for Linux, macOS, and Windows on both amd64 and arm64. Linux libraries target Debian 12 / glibc 2.36.

Extract the library into the corresponding plugin directory, for example:

```text
plugins/linux/amd64/client-usage.so
plugins/linux/arm64/client-usage.so
plugins/darwin/amd64/client-usage.dylib
plugins/darwin/arm64/client-usage.dylib
plugins/windows/amd64/client-usage.dll
plugins/windows/arm64/client-usage.dll
```

Merge this block into the existing CPA configuration:

```yaml
plugins:
  enabled: true
  dir: "plugins"
  configs:
    client-usage:
      enabled: true
      database_path: "./data/client-usage.sqlite"
      timezone: "Asia/Shanghai"
      retention_days: 0
```

On Windows, keep the database in a directory whose permissions restrict access to the CPA service account and administrators. The database and its companion files inherit that directory’s access rules.

Restart CPA and open **用量统计** in the management center's plugin section. The dashboard currently uses Chinese labels.

The stable plugin is listed in the official store as **CPA Client Usage**. An optional alternate registry is:

```yaml
plugins:
  store-sources:
    - "https://raw.githubusercontent.com/XuPaoYe/cpa-client-usage/main/registry.json"
```

No panel upgrade is required. Sign into the stock, same-origin CPA panel with **Remember password** enabled, then open Usage Statistics from the plugin menu. The plugin follows the official [trusted resource page pattern](https://github.com/router-for-me/CLIProxyAPIDocs/blob/main/docs/en/plugin/management-api.md) and automatically reuses that saved login. It has no separate password form and never persists a second credential. Direct navigation shows a login notice; statistics and CSV remain protected by CPA management authentication.

Same-origin saved login is required by the stock panel: unsaved and cross-origin sessions cannot supply a management key. Those cases display a notice to return to CPA login. The previously available [panel patch](integrations/cpamc-client-usage.patch) remains optional for users who already use it; it is not needed for this release.

Opening the dashboard with a saved same-origin CPA login imports missing client names from this browser’s remarks for the same connection. Existing names are preserved. Unnamed clients display their masked key. Manage remarks in the CPA panel. In Data Management you can refresh client remarks and upstream account names from CPA.

Use Refresh All in the CPA toolbar to reload the statistics.

## Accounting and storage

- Account totals follow the provider-scoped credential ID and index pairs supplied by CPA callbacks or account sync. Sync can name accounts before the first call and reconcile historical buckets. Index-only usage stays separate if multiple credentials claim that index.
- Counts represent deduplicated **usage records**, including retries, account switches, and additional-model billing records. They are not exact client or upstream request counts. Rates and latency summaries use the same record unit.
- The default view shows generation records. The non-generation filter uses CPA’s callback flag and may include counts and credential failures. Count-only endpoints appear only when CPA publishes a usage record.
- Total tokens use CPA's reported total. Cache and reasoning counters can overlap with input or output counters.
- Missing usage remains visible in record and failure counts. Partial records without a reported total are explicitly flagged, without guessing a sum.
- Explicit zero cache reads remain zero. Ambiguous historical or legacy cache counters are marked for review; summed counters remain available through JSON and CSV.
- The official usage callback supplies all token counters. The plugin does not consume the official destructive, short-lived usage queue. The upstream API-key endpoint exposes recent success and failure counters, rather than historical client-key token totals.
- Schema 3 converts earlier request rows into daily totals and validates counts and token sums before committing. Identities and remarks are preserved. Individual execution details, hourly trends, and exact P95 are no longer available after conversion. Back up the SQLite database before upgrading if you need to roll back or keep the original details.
- Daily rows are grouped by calendar day, client key, provider, model, account, execution kind and outcome. The database uses the zone selected when daily aggregation is initialized. Average latency and streaming time to first token use only positive measurements. CSV exports daily summaries.
- The database stores HMAC client identifiers and masked key suffixes plus short-lived execution fingerprints for replay protection. Raw keys, individual request fields, bodies, and response headers are not persisted. Fingerprints are rotated after about 24 hours as new events arrive. A replay after its fingerprint expires can be counted again.
- Upgrades, restarts, and the default CPA uninstall preserve the database. The explicit **清空统计** action requires confirmation and deletes all usage totals while keeping remarks and configuration. A positive retention period keeps today and the preceding configured number of calendar days. Late arrivals outside this window are ignored. SQLite reuses freed pages, so deleting history may leave the file size unchanged.

## Build and validate

Requires Go 1.26+, a C compiler, Node.js 24+, npm, and Python 3.

```sh
make verify
make package
```

Build Linux packages with the Debian 12 toolchain:

```sh
docker build --output type=local,dest=dist -f Dockerfile.linux .
python3 scripts/container-smoke.py dist/client-usage_0.1.32_linux_amd64.zip --platform linux/amd64
```

Use arm64 in the filename and platform option on Linux arm64. The container test uses the official CPA image and local synthetic Codex/Gemini upstreams.

Compatibility was checked against CPA v8.1.16 and CPAMC commit d4c948e95278cd73f8b9f9a1d949bb43f90cdd3d. See the [validation record](docs/VALIDATION_CN.md) for test scope.

## License

MIT. See [third-party notices](THIRD_PARTY_NOTICES.md) for the management panel components and dependency licenses.
