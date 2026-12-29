<img src="assets/logo.svg" width="88" height="88" alt="CPA Client Usage logo">

# CPA Client Usage

CLIProxyAPI（CPA）的 **API Key 用量统计与 Token 排行**插件，版本 `0.1.32`。在 CPAMC 管理面板里查看哪个 Key 消耗的 Token 最多、主要调用哪些模型，以及每日用量如何变化。

插件在 CPA 进程内运行，用量保存到本地 SQLite。页面内置在动态库中，从管理面板侧栏的“用量统计”打开，不需要另开 Node/Python 服务。

## 已实现

- 客户端 Key 排行只展示当前筛选范围内有记录的 Key；排行搜索只影响列表。日期和顶部筛选应用于全页。CSV 在「数据管理」中按当前范围导出；刷新 Key 备注、刷新账号名称和清空全部历史收在「数据管理」。
- 用量概览、Token／记录／失败趋势、提供商占比，以及按总 Token 排序的客户端 Key、提供商、模型和上游账号列表。每日趋势与汇总支持按最长 366 天的日期范围筛选。排行可就地展开查看指标。
- 输入、输出、推理、缓存读取、缓存创建、宿主报告总 Token、用量记录数、失败、平均耗时、流式首字延迟和最近调用时间。
- 可展开的质量诊断显示 429、5xx 等失败分布。展开客户端 Key 可查看按 Token 排序的前 5 个提供商／模型组合。
- 今天、近 7/30 天、自定义日期；可配置 IANA 时区，按本地自然日汇总，空白日期补零。
- Token 显示单位统一切换：自动、M（百万）、亿、完整整数。例如 `12.35 M`、`1.26 亿`；总量卡只显示一次所选单位的数值，需要精确值可选择「完整数值」，CSV 始终导出原始整数。
- 客户端 Key 自动补齐缺失名称；备注由 CPA 面板管理，移除配置后保留用量历史。
- CSV 按天、客户端 Key、供应商、模型和账号导出用量汇总，含 Token 分项、失败数、平均耗时、流式平均首字延迟和用量缺失数。单次最多导出 10,000 行，超出时提示缩小筛选范围。
- 本地持久化、执行 ID 去重、事务写入；不保存原始 Key、请求/响应正文或完整响应头。
- 使用 CPAMC 官方 Select 源码、样式、下拉定位与主题变量，支持键盘选择、Esc 关闭；插件跟随 CPA 的浅色（骨白）、纯白、深色和系统主题。日期范围使用同一个面板选择开始和结束，支持区间高亮、宽屏双月、窄屏单月、方向键及 Page Up/Down。点确定后一次应用范围，取消不改变统计；最多选择 366 天。
- 可选 CPAMC 通信适配：不勾选“记住密码”也能复用当前登录；管理密钥不通过消息传给 iframe。主题和刷新使用面板顶部操作。

## 安装插件

在 CPA 管理面板打开 **插件 → 商店**，搜索 **`client-usage`**，选择作者 **XuPaoYe** 的条目安装。

手动安装时，使用与你**运行 CPA 的机器**一致的系统/CPU 包。管理面板在哪台电脑打开，并不能决定插件应使用哪个平台的包。

以 macOS Apple Silicon 为例，停止 CPA 后解压发布包，将动态库放到 CPA 配置的插件目录：

```text
plugins/darwin/arm64/client-usage.dylib
```

本版提供 macOS、Linux 和 Windows 的 amd64、arm64 安装包。手动安装时，按宿主架构选择 `plugins/<系统>/<架构>/`：macOS 使用 `darwin` 和 `client-usage.dylib`，Linux 使用 `linux` 和 `client-usage.so`，Windows 使用 `windows` 和 `client-usage.dll`。Linux 包以 Debian 12 / glibc 2.36 为构建基线。

在 Windows 上，请将数据库放在仅 CPA 服务账户和管理员可访问的目录中。数据库及其附属文件会继承目录的访问权限。

合并下面配置到现有 `config.yaml`，不要覆盖原来的账号、Key 和其他配置：

```yaml
plugins:
  enabled: true
  dir: "plugins"
  configs:
    client-usage:
      enabled: true
      database_path: "./data/client-usage.sqlite"
      timezone: "Asia/Shanghai"
      retention_days: 0 # 0 保留全部，正数启用过期汇总清理
```

确保 CPA 运行用户可以写入数据目录。相对路径基于 CPA 工作目录；Docker 建议将数据目录和插件目录挂载为持久卷。

重新启动 CPA，打开管理中心 → 侧栏“插件”区域 → “用量统计”。从当前浏览器打开统计页时，插件会尝试从官方面板补齐 Key 备注。无需为本插件额外开启旧用量队列功能。

只有装入本插件且启用后才能看到菜单。插件注册失败时查看 CPA 启动日志；不要把“动态库已加载”当成“能力注册成功”。

## 与官方管理面板配合

### 直接使用官方原版 CPAMC（无需升级面板）

插件遵循官方[受信任资源页模式](https://github.com/router-for-me/CLIProxyAPIDocs/blob/main/docs/cn/plugin/management-api.md)，自动复用管理中心已保存的登录，不再显示独立密码框。

1. 使用 CPA 自带的同源 `management.html`，登录时勾选官方的“记住密码”。
2. 从官方侧栏的插件区域打开“用量统计”，插件会自动验证并连接。
3. 退出 CPA 后会清除当前页面的连接和数据。直接打开独立插件地址只显示登录提示，不读取统计。

管理密钥只由 CPA 自身的登录功能保存；插件不另外写入密码、Cookie 或会话文件。跨源部署或未勾选“记住密码”时，官方不会提供可读取的管理密钥，因此显示返回 CPA 登录的提示，不会退回插件密码输入框。

统计、同步、导出和手动清空接口继续由 CPA 管理鉴权保护。公开的资源 URL 只提供静态页面代码，不包含统计数据或管理密钥，不能当作数据访问凭证。

同源情况下自动跟随父页面主题。进入插件页并验证官方已保存登录后，插件读取当前浏览器为该 CPA 连接保存的 Key 备注。有备注时才读取客户端 Key 配置，匹配成功后补齐插件中的空白名称。没有名称的条目显示脱敏 Key。

### 已有可选面板适配（非必需）

旧版本提供的 `management-client-usage.html` 是基于官方 CPAMC 指定提交构建的完整面板，仅增加这个插件的通信桥。备份原 `management.html` 后，将它重命名为 `management.html`，放到 CPA 实际提供管理面板的静态目录。目录因你的部署方式、`MANAGEMENT_STATIC_PATH` 设置而异，不要直接覆盖一个未经确认的路径。

如使用定制面板，合并：

```yaml
management:
  disable-auto-update-panel: true
```

这样可以避免官方面板自动更新覆盖本地适配。插件采集能力不依赖这块适配：即使恢复原版面板，历史和统计仍在。

希望自行维护或升级面板，可在对应 CPAMC 源码目录应用 `integrations/cpamc-client-usage.patch` 后构建：

```sh
git apply --check /path/to/cpamc-client-usage.patch
git apply /path/to/cpamc-client-usage.patch
bun install --frozen-lockfile
bun run verify
```

补丁基线：`d4c948e95278cd73f8b9f9a1d949bb43f90cdd3d`。其他版本先检查补丁，不能保证直接套用。

需要更新统计时，点击 CPA 顶栏的「刷新全部」。

## 统计口径

- **用量记录数**：短期使用官方执行 ID 的摘要去重；重试、切换账号、图片工具附加模型用量均可产生多条。不是精确的客户端 HTTP 请求数或独立上游请求数。成功率和平均耗时也按这些用量记录计算。
- **记录类型**：默认查看生成记录。「非生成记录」对应 CPA 用量回调中的非生成标记，可能包含计数或凭证异常。计数端点只有在 CPA 发送用量回调时才会计入。
- **Token 总量**：使用 CPA 的 `TotalTokens`，不把推理、缓存再次相加。Gemini 与 Codex 的分类包含关系不相同。
- **缺失用量**：未返回可用计数的记录保留在记录数/失败数中，CSV 保留缺失数量；不能据此判断它没有真实消耗。仅有分项、总量为零的记录另标记为“总量缺失”，保留原始分项，不猜测总量。
- **缓存读取**：官方明确上报的零值保持为零，只有字段缺失时才兼容旧 CachedTokens。旧库或兼容事件中读取/创建归属无法确认的记录标记为“待核对”，原值在 API/CSV 保留；不影响 CPA 已上报总 Token。
- **耗时**：平均耗时只统计大于零的已上报耗时，全部未上报时显示未知。零值和缺失值在旧数据中无法区分。
- **账号归属**：同一提供商的回调或账号列表明确给出 AuthID 和 AuthIndex 的对应关系后，按同一账号展示已有汇总。多个账号共用索引时，仅有索引的记录单独显示。只有旧摘要时无法从名称推断归属。
- **Key 名称**：名称不是身份，相同名称的不同 Key 分开统计；排序和改名不改变历史。轮换 Key 产生新条目。
- **时间**：日期范围两端均包含所选日期；后端使用开始时刻包含、结束日期次日零点不包含的区间。
- **备注显示**：自动补名保留已有名称。手动刷新从 CPA 读取非空备注并更新插件的显示名称，不会修改 CPA 配置；面板备注为空时保留已有名称；没有名称时显示脱敏 Key。

## 数据与可靠性

原始客户端 Key 只用于内存中的身份解析，数据库保存 HMAC 标识和脱敏尾号。身份派生密钥保存在同一个 SQLite 数据库中，备份数据库即可保留身份关联。

报表使用独立的只读连接和一致性快照，查询期间可继续写入。SQLite 使用 WAL 和 `synchronous=FULL`，用量回调完成前提交事务。正常重启保留已提交数据，保留去重摘要期间，重复投递只累计一次。宿主仍有内存事件队列，突然断电/崩溃可能丢失尚未交付到插件的事件，因此不宣称端到端绝对零丢失。

插件直接接收 CPA 的官方用量回调，SQLite 只保存按日期、客户端 Key、供应商、模型、账号、记录类型与结果分类的累加值。短期去重只保留约 24 小时的执行 ID 摘要，持续有新事件时自动轮换。摘要过期后再次投递同一条记录，可能重复计数。CPA 官方用量队列读取时会取走记录，最长留存 1 小时，适合传输，不提供可重复查询的长期历史。官方上游 API Key 接口只有近期成功、失败计数，无法替代客户端 Key 的历史 Token 汇总。

`retention_days` 控制每日汇总的保留期限。默认 `0` 保留全部统计。设为 N 天时保留今天和此前 N 个自然日，后台定期清理更早的汇总，超过保留期限的迟到记录不再写入。“清空统计”需要在页面确认，会删除所有日期的插件用量汇总，保留 Key 备注、账号标签和配置。SQLite 会复用删除后腾出的页，数据库文件可能保持原大小。升级、重启和 CPA 默认卸载流程会保留数据库。

v0.1.18 首次打开旧库时，将历史执行记录迁移到 schema 3 的每日汇总。迁移校验记录数、失败数及 Token 分项后才提交，保留备注与身份。旧执行明细在转换后不再保留，按小时趋势与精确 P95 也不再提供。升级前可停 CPA 备份 SQLite 文件，或使用 SQLite Backup API。需要降级时使用升级前的备份。更新时沿用原 `database_path`，已有库继续使用创建汇总时记录的时区。

JSON/CSV 统计接口由 CPA 管理鉴权保护；公开页面资源只包含静态壳和接口路径。插件仅在官方同源插件菜单中读取当前连接的已保存管理登录，验证连接匹配；退出、切换连接或登录信息不可读时停止请求，不复制保存管理密钥。插件不新增未鉴权的数据接口。

## 兼容性与本次验证

- CPA 源码基线：`925a45feffcf925e6dc92bbea1c25421d8a07074`（v8 main）。原生 ABI 1，使用 schema 6；更早发行版未逐版本验证。
- CPAMC 基线：`d4c948e95278cd73f8b9f9a1d949bb43f90cdd3d`。
- 发布流程在 macOS、Linux、Windows 的 amd64 和 arm64 上构建并运行动态库加载、统计、去重和持久化测试。
- Linux 两个平台已使用官方 `eceasy/cli-proxy-api` v8.1.16 容器验证插件加载、Codex/Gemini 非流式与 SSE 模拟调用、失败归属和 CSV。镜像索引摘要为 `sha256:10db1f4b32dcdbfa1b341a5b3b80260abee71be1b42b3cf10eb846984e08ba7c`。不同机器上的性能需要按实际工作负载测量。
- 已用本地模拟上游跑通实际 CPA 的 Codex/Gemini 执行器、流式与非流式请求、客户端 Key 归属、失败/缺失用量和 CSV。
- 浏览器验证了官方原版面板勾选“记住密码”后复用登录、未勾选时显示提示、Key/提供商筛选、Token 单位切换和官方下拉菜单。
- 未连接你的真实 CPA 实例，没有改动你的生产配置，也没有调用真实付费模型。

源码仓库为 [XuPaoYe/cpa-client-usage](https://github.com/XuPaoYe/cpa-client-usage)，安装包通过 GitHub Releases 发布。官方插件商店已收录，搜索 `client-usage` 即可找到。

如果需要手动配置插件源，可在 CPA 配置中添加以下地址。

```yaml
plugins:
  store-sources:
    - "https://raw.githubusercontent.com/XuPaoYe/cpa-client-usage/main/registry.json"
```

## 从源码构建

需要 Go 1.26+、C 编译器、Node.js 24+、npm、Python 3。在目标平台本机执行：

```sh
make verify
make package
```

macOS 发布包位于 `dist/client-usage_0.1.32_darwin_arm64.zip`。Linux 使用 Debian 12 容器构建，插件动态库的 CPU 和 C 运行库必须与宿主匹配。

```sh
docker build --output type=local,dest=dist -f Dockerfile.linux .
python3 scripts/container-smoke.py dist/client-usage_0.1.32_linux_arm64.zip --platform linux/arm64
```

在 amd64 Linux 上将文件名和 `--platform` 中的 `arm64` 改为 `amd64`。该测试使用官方 CPA 镜像和本地模拟上游。

若已有 CPA 二进制，可追加完整宿主测试：

```sh
python3 scripts/host-smoke.py /path/to/cli-proxy-api dist/client-usage.dylib
```

测试只使用临时目录、合成测试 Key 和 loopback 模拟上游，不需要真实 OAuth 账号。

## 本版边界

本版没有费用结算、每 Key 限额、自动账号调度、客户端自助登录、剩余额度查询和旧数据导入。UI 文字为中文；主题跟随面板，但尚未完整翻译为面板的其他语言。

每日汇总的存储量取决于活跃维度组合数量和短期去重记录数。
