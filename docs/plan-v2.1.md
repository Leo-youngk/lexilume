# LexiLume 方案深度缺陷审计与 v2.1 完善开发计划

> 本评审已直接核对方案锁定的上游仓库 [`designfuchen/word-atlas@0f1bae41`](https://github.com/designfuchen/word-atlas/tree/0f1bae41fe5428f0f44781e60282525407b5ae46)（含 `index.json`、`entries/*.json`、`src/store/srs.ts`、`src/store/store.ts`、`src/lib/audio.ts`、`src/lib/text.ts`、`public/sw.js`、`CONTENT_LICENSE.md`），并对照 iOS Standalone PWA 运行机制、FSRS-6 调度行为与 Cloudflare 平台边界完成了逐项审计。

---

## 第一部分：v2.0 方案核心缺陷审计（共 11 项）

### P0 · 架构与实现阻断级缺陷（开工前必须定案）

#### 1. 上游词库与 v2.0 义项模型存在结构性错配，且核心示范短语并不在上游库中
- **实查证据**：
  - 上游 `word-atlas` 是**词条级（word-level）**而非义项级：`senses` 是无 ID 数组 `[{pos, zh, en}]`；每个词条固定 2 条例句（`ex[0]` 日常短句、`ex[1]` 雅思长句），**没有 `ex ↔ sense` 映射字段**，也**没有 `img ↔ sense` 验证字段**。例如 `leak` 有 3 个义项（`n. 泄漏；漏处`、`v. 漏出；泄漏`、`v. 泄露秘密`），但 2 条例句均只覆盖名词漏水，“泄露秘密”完全无例句。
  - 方案第 05–07 节作为核心示范的 **`pick up`、`drop off`、`run out of`、`level off`、`soaked`、`past`** 在 `word-atlas@0f1bae41` 的 7,298 个词条中**全部缺失**（上游全库仅 16 个多词词条，如 `post office`、`day off`、`take away`）。
- **后果**：若直接按第 05 节开发，4,608 个多义词的次要义项被加入学习后会变成“无例句/错图裸卡”；首发三套模板的示范场景也无法挂载到上游词条 ID。
- **v2.1 修复**：引入**三层命名空间词库模型**（Layer 0 上游词光基线 + Layer 1 内置策展短语与模板种子包 + Layer 2 个人表达层），并增加构建期 `sense-registry.json` 与离线挖空/匹配审计管道。

#### 2. iOS Safari 离线音频 `Range` 请求陷阱（照搬上游 `sw.js` 会直接击穿 A07）
- **实查证据**：上游 [`public/sw.js`](https://github.com/designfuchen/word-atlas/blob/0f1bae41fe5428f0f44781e60282525407b5ae46/public/sw.js) 第 23 行直接跳过带 Range 头的请求：`if (req.headers.has("range")) return;`，且媒体缓存采用单桶 FIFO 暴力裁剪 `trim(MEDIA, 1500)`。
- **后果**：iOS Safari / 主屏 PWA 播放 `<audio>`（MP3）时默认发送 `Range: bytes=0-1` 探测请求及分段 Range 请求。放行给网络会导致**飞行模式下已缓存音频 100% 播不出来**；单桶 FIFO 还会把“今日离线包”中的媒体误删。
- **v2.1 修复**：
  1. Service Worker 实现完整的 **`206 Partial Content` 缓存切片合成**（或播放层通过 `fetch → Blob → ObjectURL` 喂给复用单例 `<audio>`，规避 Safari Range 探测和 Web Audio 受物理静音键影响的问题）；
  2. 媒体缓存拆为受保护的 `today-pack` 桶与带 LRU 淘汰策略的 `media-lru` 桶。

#### 3. FSRS-6 与「两按钮 + 次日首测 + 组内回插」存在三处调度逻辑冲突
- **实查证据**：上游 [`src/store/srs.ts`](https://github.com/designfuchen/word-atlas/blob/0f1bae41fe5428f0f44781e60282525407b5ae46/src/store/srs.ts) 配置了 `enable_short_term: true, learning_steps: ["1m", "10m"], relearning_steps: ["10m"], enable_fuzz: true`。
- **后果**：
  1. **首次 Good 10 分钟后复现**：新词昨日初见、今日首次无提示回想点「想起来了（Good）」，若沿用 `learning_steps: ["1m", "10m"]`，`ts-fsrs` 会排到 **10 分钟后到期**，而不是数天后；
  2. **组内回插打爆 Difficulty**：点 `Again` 后隔 3 张（约 30 秒）回插，若每次组内重试都直接再喂一次 FSRS 评分，短时间内连错会把 `difficulty` 打满到天花板（Ease Hell），且 `now < due` 会产生异常短间隔；
  3. **随机 fuzz 破坏回归与一致性**：`enable_fuzz: true` 若不固定 seed 或不依赖快照撤销，测试夹具难以确定性验证。
- **v2.1 修复**：明确分离**组内重练机制**与**FSRS 正式记忆评分**；调整 `learning_steps: []`（因初见已隔夜，首次 Good 直接由 FSRS-6 初始稳定性 `S0` 毕业入 Review）；同一学习组内仅首次正式评分计入 FSRS 惩罚，组内回插重练答对仅完成毕业出队，不重复叠加 `lapses`。

#### 4. 私有 Worker 缺少鉴权方案与服务端持久化选型
- **缺陷**：第 07–08 节要求私有 Worker 鉴权、限额、按 `requestId` 幂等去重和保留“处理中”状态，但全篇未定义**单人纯静态前端如何安全鉴权**，第 11 节也未列出 **Worker 侧存储组件**（Worker 内存跨 isolate 不持久）。
- **后果**：前端硬编码密钥会导致公网被刷账单；给整站套 Cloudflare Access 会破坏 iOS Standalone PWA 启动体验（跳出至 Safari 导致 Cookie 隔离或白屏）；无 KV/D1 无法在手机锁屏断连后“取回原任务”。
- **v2.1 修复**：前后端同域 `/api/*`（零 CORS 预检）+ 首次应用内口令配对换取 `HttpOnly + Secure + SameSite=Strict` 会话 Cookie（或受控设备 Token）；Worker 侧使用 **Cloudflare KV / D1** 持久化幂等任务表与每日额度计数，并结合 `ctx.waitUntil()` 保证客户端切后台断连后结果依然落盘可取回。

#### 5. AI 接口契约缺失 `个人表达解析` 与 `任务轮询`，模板 Schema 不完整
- **缺陷**：
  - 第 07 节的「＋表达」流程缺少对应端点定义（仅在第 08–09 节写了 `/api/scenes` 和 `/api/attempts/feedback`）；
  - 第 08 节仅给出了 `transfer` 的极简片段，缺少 `clozeSpans`、中文译文、任务提示、以及 `direction` / `state` / `dialogue` 的完整 Schema；
  - 缺少 `GET /api/tasks/:requestId` 取回接口，无法兑现第 08 节“网络结果不确定时优先取回原任务”。
- **v2.1 修复**：补全 `POST /api/expressions/resolve`、`POST /api/scenes`、`POST /api/attempts/feedback` 与 `GET /api/tasks/:requestId` 四端点契约，并定义统一联合类型 `ScenePayloadV1` 及 Zod 强校验降级规则。

---

### P1 · 重要工程与体验漏洞

#### 6. 手势与滚动冲突：揭晓态误略过、iOS 橡皮筋回弹与双击穿透
- **缺陷**：大字号下扩展说明区可滚动，但“卡片空白区纵向上滑换卡”极易与“向上滑动阅读长例句/用法说明”冲突，导致复习揭晓后想往下看解释却把卡划走；同时缺少 `overscroll-behavior: none` 与揭晓后评分按钮防穿透冷却窗口。
- **v2.1 修复**：锁定 `100dvh` 根容器，将手势区域严格限定为非滚动的插画与词头区（滚动区内绝不冒泡为换卡）；复习揭晓后给底部评分按钮设置 `300ms` 激活护盾，防止双击穿透；对照卡始终保留显性的例句展开/收起按钮，不强依赖极窄的图片空白区。

#### 7. iOS 主屏 PWA 四项真机深坑未覆盖
- **缺陷**：
  1. **R2 跨域 Opaque Response 陷阱**：若 R2 放在独立子域且未配 CORS，`fetch()` / Cache Storage 会缓存 7MB 估算体积的 opaque 响应，触发配额提前耗尽且无法做 206 切片；
  2. **软键盘 `visualViewport` 错位**：iOS 弹起键盘时不收缩 `100dvh`，收起键盘常留白边或卡滚；
  3. **多窗口同步与 SW 更新撕裂**：上游 `sw.js` 无条件 `skipWaiting()` 会导致正在刷卡的旧 JS 与新版本资源清单错位；
  4. **Liquid Glass 动效掉帧与存储静默回收**：拖动中多层 `backdrop-filter` 易掉帧，且 `prefers-reduced-transparency` 在部分 iOS WebKit 中不可靠；长期仅存本地无备份提醒存在数据清零风险。
- **v2.1 修复**：R2 走同域 `/media/v1/*`；输入面板绑定 `visualViewport` 并于 `blur` 复位滚动；SW 采用组末平滑切换；单卡限制毛玻璃元素 ≤ 2 个并提供手动「实色模式」开关；增加 `navigator.storage.persist()` 探测与无打扰定期备份徽标提醒。

#### 8. 撤销回滚用「差异 diff」复杂度高且易出错
- **缺陷**：第 11 节提到动作保存“还原所需差异”，但在 `Again` 队尾回插 + 多次撤销 + AI 面板切回 + 统计重算交织时，diff 逆操作极易产生游标偏移或回插残影。
- **v2.1 修复**：改用**每动作轻量完整快照（ActionSnapshot，单条约 1–2 KB，本组保留最近 50 步）**，撤销操作变为确定性 O(1) 状态恢复，配合 `BroadcastChannel` 实时同步多标签页 `sessionRev`。

#### 9. 「换场景回想」指标在无 AI 时冷启动分母为 0，且挖空与保密存在边界漏点
- **缺陷**：
  - 上游 `src/lib/text.ts` 的 `headwordPattern` 仅支持相邻多词（不支持可分短语 `pick the package up`），且只挖第一处匹配，句内第二处出现同词会直接泄题；
  - 无 AI 的基础版中，若复习反复使用 `ex[0]`，标过 `Again` 的词下次不会自动换成 `ex[1]`，核心指标「换场景回想」分母为 0；
  - 复习未揭晓态若保留例句音频入口，点击会直接念出答案词。
- **v2.1 修复**：构建期对 14,596 条例句执行全量离线挖空审计（检测多处泄题与可分短语），生成静态 `clozeSpans`；基础版在 `Again` 后下次复习优先切到 `ex[1]` 或模板视角，保证无 AI 也能验证核心指标；复习未揭晓态彻底隐藏词音与例句原音按钮。

---

### P2 · 资产管理、许可证与排期优化

#### 10. 关键设计资产为私有 ChatGPT 链接 + NGSL 许可证传染风险 + 验收屏幕覆盖单一
- **缺陷**：
  - 第 02、05 节的视觉稿和 20 条样本 JSON 链接为 `chatgpt.com/library?file_id=...` 个人私有链接，随时可能失效且无法纳入版本控制；
  - NGSL 词表采用 **CC BY-SA 4.0（ShareAlike）**，若直接合入 CC BY 4.0 词库数据会产生许可传染；
  - 真机验收仅列出大屏 `iPhone 18 Pro Max`（~440pt 宽），容易掩盖 375–393pt 常规屏在大字号下的按钮裁切与重叠。
- **v2.1 修复**：
  - 开工前将 2 张视觉稿、20 条样本 JSON、40 条模型回归集落入仓库 `docs/design/`、`data/seeds/`、`tests/fixtures/`；
  - NGSL 仅作为构建期外部排序权重（或独立可选排序索引），不修改或混入主词库内容字段，严格遵守 `Word Atlas contributors — CC BY 4.0` 署名规范；
  - 真机与模拟器验收增加 375–393pt 常规宽度 + 动态大字号回归（新增 **A24**）。

#### 11. 12–18 人日估算偏紧，未切分可独立交付的两阶段 Release
- **缺陷**：单人同时交付数据管道、R2 迁移、全新 IDB 事务内核、SW 206 音频引擎、3 套交互模板、Worker+AI+40 条回归与 22 项真机测试，实际工作量更接近 **18–26 人日**。
- **v2.1 修复**：明确切分为 **Release 1（纯本地离线完整可用版，M1–M4，约 10–14 人日）** 与 **Release 2（AI 场景与自由表达版，M5–M6，约 8–12 人日）**，第一阶段结束即可在 iPhone 主屏稳定日用，降低并行返工风险。

---

## 第二部分：LexiLume v2.1 完善技术与开发方案

### 1. 系统架构全景

```mermaid
flowchart TD
    subgraph Client["iPhone Standalone PWA / Safari (React 19 + TS + Vite)"]
        UI["学习主卡片 / 三套本地模板 / 词库与输入面板"]
        Gest["Pointer 手势引擎 + Audio 单例控制器"]
        State["状态与事务引擎 (IndexedDB + BroadcastChannel)"]
        SW["Service Worker (App Shell + 206 Range 合成 + 双桶缓存)"]
        UI --> Gest
        UI --> State
        Gest --> SW
    end

    subgraph Edge["Cloudflare 同域部署 (lexilume.app)"]
        Pages["Cloudflare Pages (静态壳 + 版本化索引与分块 JSON)"]
        MediaRoute["同域媒体路由 /media/v1/* (Immutable)"]
        R2["Cloudflare R2 (37,501 个插画与录音文件)"]
        API["私有 Worker /api/* (Cookie/Token 鉴权 + 限额 + waitUntil)"]
        KV["Cloudflare KV / D1 (幂等任务表 + 缓存 + 额度日志)"]
        LLM["文字模型 (JSON Schema Strict Structured Outputs)"]
        MediaRoute --> R2
        API --> KV
        API --> LLM
    end

    SW -->|App Shell & Chunks| Pages
    SW -->|插画 & 录音预取/今日包| MediaRoute
    State -->|个人补卡 / 换场景 / 自由反馈 / 任务取回| API
```

> [!IMPORTANT]
> 所有前端资源、`/media/v1/*` 媒体路由、`/api/*` Worker 路由统一挂载在同一主域下，彻底消除 CORS 预检、Safari 第三方 Cookie 限制以及 Cache Storage 的 Opaque Response 体积膨胀问题。

---

### 2. 三层词库与数据契约（解决上游错配）

#### 三层命名空间与稳定 ID 规则
| 层级 | 命名空间前缀 | 来源 | 说明与边界 |
| :--- | :--- | :--- | :--- |
| **Layer 0 · 上游基线** | `wa:<entryId>:s<k>` | `word-atlas@0f1bae41` | 7,298 词条；`s0` 为默认主学习义项；`s1/s2` 经离线脚本检查是否有对应例句，无例句/未验证图时在详情页可见，加入学习默认走“中文提示/搭配回想”，不强行展示未验证插画。 |
| **Layer 1 · 策展种子包** | `curated:<slug>:<sense>` | 仓库 `data/seeds/` | 补齐上游缺失的高频口语短语与对照词（`pick up`、`drop off`、`run out of`、`level off`、`soaked`、`past` 等），承载首发 3 套模板示范与 20 条回归场景。 |
| **Layer 2 · 个人表达层** | `user:<ulid>` | 用户手动 / AI 解析 | 存于本机 IndexedDB；若匹配到已有 Layer 0/1 义项，优先写入 `senseAlias` 指向既有 `senseId`，避免重复建卡。 |

#### 构建期离线数据管线（`scripts/build-lexilume-data.ts`）
1. 读取锁定提交的 `word-atlas` 数据，校验并生成不可变 `sense-registry.json`（保证后续上游升级时既有 `senseId` 零漂移）。
2. 对全部 14,596 条例句执行**严格挖空审计**：
   - 支持不规则动词、形态变化、**可分短语多片段**（`pick ... up`）；
   - 检测**句内二次出现泄题**（若同一句其余位置包含目标词根或直接同形词，标记 `clozeSafe: false, leakReason: "duplicate_occurrence"`）；
   - 仅 `clozeSafe === true` 的例句允许进入英文挖空题，其余自动降级为“中文语境回想题”。
3. 生成版本化内容清单 `manifest.<hash>.json`、紧凑搜索索引（含中英文前缀/子串搜索字段）、按 100 条分块的扩展词条 JSON 以及 `missing-media-report.json`。

#### 统一场景数据契约 `ScenePayloadV1`（前后端与模板共用 Zod Schema）

```ts
export type SceneTemplateKind = "transfer" | "direction" | "state" | "dialogue";

export interface SceneView {
  viewId: string;
  labelZh: string;                 // 分段条标签，如 "借出 (我→她)"；复习未揭晓前隐藏含目标词英文
  blindLabelZh: string;            // 复习未揭晓时的脱敏标签，如 "视角 A"
  focusSenseId?: string;           // 可关联另一对照义项，如 lend / borrow
  en: string;
  zh: string;
  clozeSpans: [number, number][];  // 精确 UTF-16 起止索引，支持可分短语多空
  audioUrl?: string;
}

export interface ScenePayloadV1 {
  schemaVersion: 1;
  sceneId: string;
  senseId: string;
  template: SceneTemplateKind;
  source: "curated" | "atlas" | "ai" | "manual";
  promptZh: string;                // 如："昨天你向同事借了一个充电器，用英文向第三人说明"
  assetRef?: {
    imageId: string;               // 必须在受控资产白名单内
    version: string;
    hotspots?: Array<{
      viewId: string;
      x: number; y: number; w: number; h: number; // [0..1] 归一化坐标
      a11yLabelZh: string;
    }>;
  };
  facts:
    | { kind: "transfer"; eventType: "loan" | "trade" | "give"; from: string; to: string; item: string; actors: Record<string, string> }
    | { kind: "direction"; mover: string; landmark: string; boundary: string; modes: Array<{ viewId: string; pathType: "toward" | "past" | "into" }> }
    | { kind: "state"; entity: string; actionZh: string; beforeLabelZh: string; afterLabelZh: string; levelBefore: number; levelAfter: number }
    | { kind: "dialogue"; speakerA: string; speakerB: string; contextZh: string };
  views: SceneView[];
  defaultViewId: string;
}
```

---

### 3. 修正后的 FSRS-6 与学习状态机

```mermaid
stateDiagram-v2
    [*] --> Unseen
    Unseen --> Introduced: 前台展示 >= 800ms 或主动听音/展开例句
    Unseen --> Unseen: 快速划走 (本组去重，留候选池)
    Introduced --> FirstRecallDue: 跨入下一本地学习日 (studyDay 递增)
    FirstRecallDue --> Review_Graduated: 首次评分 Good (learning_steps 为空，由 S0 排期)
    FirstRecallDue --> Relearning_InSession: 首次评分 Again (记 FSRS Again + 组内隔 >= 3 张回插)
    Review_Graduated --> Review_Graduated: 到期复习 Good
    Review_Graduated --> Relearning_InSession: 到期复习 Again (记 FSRS Again + 下次优先换场景)
    Relearning_InSession --> Review_Graduated: 同组回插答对 (出队，不二次叠加 lapses)
    Relearning_InSession --> Relearning_InSession: 同组回插再错 (记录 attempt，顺延至下组或次日)
```

#### 关键调度规则修正
1. **学习日定义**：采用用户设备本地日历日 `YYYY-MM-DD`（同时记录当时 IANA 时区）；已开启的组锁定队列与版本清单，跨午夜或跨时区先恢复原组。
2. **两按钮评分策略（`ts-fsrs@5.4.2`）**：
   - 初始化参数：`request_retention: 0.9`、`enable_short_term: false`（或 `learning_steps: []`, `relearning_steps: []` 交由应用层明确管理同组回插），配合固定 seed / 可控 fuzz 以支持确定性测试；
   - **同组单次惩罚原则**：同一张卡在同一次学习组内，仅**第一次** `Again` 写入 FSRS `Rating.Again` 更新 `lapses`/`difficulty`；同组隔 ≥ 3 张后的回插重练答对仅标记本组毕业并写入 `attemptLog`，彻底杜绝 1 分钟内连错把难度打满。
3. **「换场景回想」无 AI 闭环**：
   - 当某义项被标过 `Again` 后，系统在其 `CardProgress` 上写入 `preferAltScene: true` 及最近展示过的 `lastSceneKey`（如 `atlas:ex0`）；
   - 下次进入复习时，题面选择器按优先级选取**不同于 `lastSceneKey`** 的可用场景：`已缓存 AI 场景 / 错因定向模板 > 内置模板另一视角 > 上游 ex[1]（经 clozeSafe 校验） > 文本语境卡`，确保即使纯离线基础版也能稳定产出「换场景无提示首次回想」统计。

---

### 4. 存储事务、快照撤销与备份一致性

#### IndexedDB Schema（`lexilume-db`, v1）
| Object Store | 主键 / 索引 | 用途 |
| :--- | :--- | :--- |
| `cards` | `senseId` / 索引 `due`, `lifecycle`, `source` | FSRS 状态、首次有效浏览学习日、`preferAltScene`、`lastSceneKey` |
| `sessions` | `sessionId` (`"active"` 单例 + 归档) | 锁定 `manifestVersion`、队列、`cursor`、`revealState`、`activeSceneId`、`sessionRev` |
| `actions` | `actionId` / 索引 `sessionId`, `ts`, `senseId` | 不可变动作日志（含**每步前完整轻量快照 `ActionSnapshot`**，撤销直接回滚并标 `undone: true`） |
| `personalCards` | `senseId` / 索引 `updatedAt`, `status` | 用户手动/AI 补卡草稿、原中文、自定义覆盖字段 |
| `scenes` | `sceneId` / 索引 `senseId`, `cacheKey` | 本地预置覆盖与 AI 已生成场景缓存 |
| `attempts` | `attemptId` / 索引 `senseId`, `sceneId`, `ts` | 自由表达原句、提示状态、语义反馈、错因标签及用户「反馈不合适」纠正标记 |
| `tasks` | `requestId` / 索引 `status`, `targetId` | AI 异步请求状态机（`draft → queued → pending → done | failed`），防止旧响应覆盖新编辑 |
| `prefs` | `key` | 音色、自动读音、每日新词上限、实色模式、最近备份时间 |

#### 事务与多窗口一致性
- 每次评分在单个 IndexedDB `readwrite` 事务内完成：`验证 sessionRev` → `检查 actionId 去重` → `写 ActionSnapshot` → `更新 cards` → `推进 sessions(sessionRev+1)`。
- 提交成功后立即通过 `BroadcastChannel("lexilume-sync")` 广播 `{ sessionRev, actionId }`，其余打开标签页立刻同步刷新，不等到下次点击才冲突报错。
- 导出 JSON 备份自带 `schemaVersion`、`appVersion` 与 SHA-256 校验和，支持勾选「不含自由作答原文」；导入前展示合并预览摘要，按 `senseId` / `actionId` 幂等合并（冲突保留较新 `updatedAt` 且先自动下载一份恢复前快照）。

---

### 5. iOS 手感、音频引擎与离线双桶缓存

1. **手势分区与防误触协议**：
   - 根页面 `height: 100dvh; overflow: hidden; overscroll-behavior: none;`；
   - **图片与词头区**：挂载统一 Pointer Events 识别器（`dy <= -48px && |dy| > 1.25 * |dx|` 松手换卡，`|dx|, |dy| <= 8px` 为轻点，中间区间阻尼回弹）；松手提交后启用 `250ms` 交互锁吞掉合成 click；
   - **可滚动例句/扩展区**：`overflow-y: auto; touch-action: pan-y;`，内部滑动绝不冒泡触发换卡；
   - **复习揭晓护盾**：点击揭晓后，底部「再练一次 / 想起来了」按钮带 `300ms` 防穿透保护；未揭晓态不渲染任何词音键、例句音键、角色切换词条与 AI 入口。
2. **iOS 零失败音频引擎**：
   - **Service Worker 206 Range 合成**：拦截 `/media/v1/audio/*` 请求，若命中 Cache Storage 且携带 `Range` 头，在 SW 内读取缓存字节范围并返回标准 `206 Partial Content` + `Content-Range` + `Accept-Ranges: bytes`；
   - **前端单例播放管线**：全局复用单一 `<audio>` 元素 + 单调递增 `playToken`；预取后 2 张卡片音频；换卡、切后台（`visibilitychange` / `pagehide`）立即递增 `playToken` 并 `pause()`；切回前台保持静音；若首选口音缺失自动降级至另一口音并显式标注（如「暂无美音，已播英音」）。
3. **双桶离线缓存策略**：
   - `lexilume-shell-<ver>`：App Shell + 版本化搜索索引 + 内置模板素材；
   - `lexilume-today-<sessionId>`：**受保护今日包**，显式下载本组所有词条分块、图片、预置/缓存场景与所选口音音频，逐项校验 `response.ok` 与字节数后才标记「可离线」，同组结束前绝不淘汰；
   - `lexilume-lru-media`：日常刷卡预取（后 2 张），配额紧张时按 LRU 优先清理已完成旧组的媒体；
   - 启动时调用 `navigator.storage.persist()`，并在「词库」入口提供无打扰备份状态提醒（距上次备份超 7 天或新增 ≥ 5 张个人卡时显示圆点）。
4. **视觉材质与键盘避让**：
   - 单卡内 `backdrop-filter: blur(12–16px)` 仅用于角标听音键与图片底沿分段条（≤ 2 处），配合 `@media (prefers-reduced-transparency: reduce)`、`@media (prefers-contrast: more)` 及设置内手动「清晰实色模式」开关降级为高对比实底；
   - 输入面板（搜索、＋表达、换场景、我来说一句）监听 `window.visualViewport` 动态定位保存按钮，失焦收起后强制复原视口滚动位置。

---

### 6. 私有 Worker 鉴权与三套 AI 接口契约

#### 鉴权与安全边界（单人私有部署）
- Worker 挂载在同域 `/api/*`，服务端配置 `ACCESS_PASSPHRASE` 与 `SESSION_SECRET`；
- 首次配对调用 `POST /api/auth/pair` 校验口令后，签发 `HttpOnly; Secure; SameSite=Strict; Path=/api` 签名 Cookie（有效期 90 天，支持刷新）；
- 所有生成端点强制校验：输入最大字节长度、每日/每小时调用限额、资产 ID 白名单（拒绝任意 URL 与可执行脚本）。

#### 四大标准端点（均要求 `X-Idempotency-Key: <requestId>`）
| 端点 | 用途 | 幂等与断连恢复 |
| :--- | :--- | :--- |
| `POST /api/expressions/resolve` | 输入中文原话 + 本地候选义项摘要 → 返回命中既有 `senseId` 或新建草稿（英文表达、释义、学习句、`clozeSpans`、可选推荐模板） | 先在 KV/D1 写 `pending` 锁，通过 `ctx.waitUntil()` 执行模型调用；超时或断连后客户端复用同一 `requestId` 查询结果 |
| `POST /api/scenes` | 输入 `senseId`、中文场景语境、允许模板列表、资产白名单 → 返回符合 `ScenePayloadV1` 的严格 JSON | 按 `(senseId, normalizedContext, template, promptVersion)` 命中服务端缓存直接复用 |
| `POST /api/attempts/feedback` | 输入 `attemptId`、场景事实、目标义项、任务提示、用户原句 → 返回 `{ meaning, targetUse, errorType?, quotedSpan?, explanationZh, learnerDirection? }` | 校验字段合规性与角色存在性；低置信度或校验失败时自动降级返回参考句与用户自评 |
| `GET /api/tasks/:requestId` | 查询已提交异步任务状态（`pending` / `done` / `failed`） | 解决 iOS 切后台断连后“不确定上游是否已执行”的重复扣费问题 |

---

### 7. 仓库目录规划

```text
lexilume/
├── docs/
│   ├── plan-v2.1.md                  # 归档最终产品与技术方案
│   ├── design/                       # 从私有链接落仓的 2 张视觉参考稿（leak, lend-borrow）
│   └── attribution.md                # MIT + CC BY 4.0 署名与变更说明
├── data/
│   ├── seeds/
│   │   ├── curated-senses.json       # Layer 1 策展短语（pick up / run out of / past 等）
│   │   └── scenes-20.json            # 20 条初始场景回归样本
│   └── sense-registry.json           # 构建生成的稳定义项 ID 注册表
├── scripts/
│   ├── sync-word-atlas.ts            # 从固定 commit 0f1bae41 拉取并校验基线数据
│   ├── build-lexilume-data.ts        # 离线挖空审计、分块打包、生成缺失媒体报告
│   └── upload-r2-media.ts            # 增量上传 37,501 个媒体文件至 R2 /media/v1/
├── src/
│   ├── data/                         # 索引加载、三层词库合并、媒体 URL 解析
│   ├── engine/
│   │   ├── fsrs.ts                   # ts-fsrs 适配、学习日、两按钮调度与防爆规则
│   │   ├── db.ts                     # IndexedDB 事务引擎、快照撤销、BroadcastChannel
│   │   ├── backup.ts                 # 版本化 JSON 导出/校验/安全合并
│   │   ├── audio.ts                  # 单例 <audio> + playToken 音频控制器
│   │   └── cloze.ts                  # 多片段挖空渲染与泄题保护
│   ├── sw/
│   │   └── sw.ts                     # 206 Range 合成、双桶离线包与平滑版本更新
│   ├── templates/                    # transfer / direction / state / dialogue 渲染组件
│   ├── ui/                           # 主学习卡、手势层、听音键、分段条、词库与输入面板
│   └── ai/                           # 任务队列、幂等提交、Zod 校验与降级封装
├── worker/                           # Cloudflare Worker (/api/* 鉴权、KV/D1、LLM 适配)
└── tests/
    ├── unit/                         # FSRS、撤销事务、挖空审计、备份合并单测
    ├── e2e/                          # Playwright iPhone 视口（390pt & 440pt）手势与离线回归
    └── fixtures/
        └── feedback-40.json          # 40 条带人工预期的语义反馈阻断回归集
```

---

### 8. 两阶段实施路线与扩展验收（A01–A25）

#### Release 1：纯本地离线完整可用版（目标：iPhone 主屏可稳定日用，约 10–14 人日）
| 里程碑 | 预估 | 核心交付 | 验收项 |
| :--- | :--- | :--- | :--- |
| **M0 · 资产落仓与脚手架** | 1 人日 | 初始化 Vite+React+TS+Vitest+Playwright，视觉稿与 20 条样本落仓，锁定 `word-atlas@0f1bae41` 拉取脚本 | 仓库构建与 CI 绿灯 |
| **M1 · 全库与媒体管道** | 2–3 人日 | `sense-registry`、Layer 1 策展包、14,596 条例句离线挖空审计、R2 同域 `/media/v1/*` 同步脚本与署名页 | A01、A09 |
| **M2 · iOS 主卡片与音频** | 3–4 人日 | 还原 leak / lend-borrow 视觉层级、Pointer 手势引擎、单例音频 + SW 206 Range 合成、`visualViewport` 键盘避让 | A02、A03、A06、A11、A13、**A23** |
| **M3 · 事务调度与离线包** | 3–4 人日 | IDB 单事务引擎、快照撤销、`BroadcastChannel`、FSRS 两按钮与无 AI 换场景闭环、受保护今日包、备份恢复 | A04、A05、A07、A10、A12、**A24** |
| **M4 · 三套本地交互模板** | 2–3 人日 | 角色交接、方向路径、前后状态模板，热点归一化映射、分段条联动、低动态与缺图降级、未揭晓保密锁 | A14、A15、A22 |

#### Release 2：AI 场景扩展与自由表达版（约 8–12 人日）
| 里程碑 | 预估 | 核心交付 | 验收项 |
| :--- | :--- | :--- | :--- |
| **M5 · 私有 Worker 与 AI 闭环** | 5–7 人日 | 同域 `/api/*` 鉴权、KV/D1 幂等异步任务、3 个 AI 端点 + 任务取回、Zod 降级、个人补卡、换场景、自由表达与错因纠正 | A08、A16–A21、**A25**、40 条语义回归集 |
| **M6 · 真机压测与灰度发布** | 3–5 人日 | iPhone 18 Pro Max + 390pt 常规屏主屏/Safari 双测（P95 启动 ≤1s / 换卡 ≤100ms / 听音 ≤300ms / 连刷 100 张零异常）、回滚演练 | A01–A25 全通过 |

#### 新增必测验收用例（补充原 A01–A22）
| 用例 | 操作 | 必须观察到的结果 |
| :--- | :--- | :--- |
| **A23 · iOS 离线 Range 音频** | 完整下载今日包后开飞行模式，在 iPhone 主屏连续点击 20 张卡的英/美词音与揭晓后例句音。 | SW 正确返回 206 Range 切片，100% 播放成功无静音报错，P95 ≤ 300ms。 |
| **A24 · 小屏适配与存储回收** | 在 390pt 宽度开启系统超大字号完成刷卡与输入；手动清空缓存后重启应用。 | 按钮无截断重叠，说明区滚动不误触换卡；媒体缺失优雅降级为文字线索，学习进度完好且提示恢复。 |
| **A25 · 鉴权与断连取回** | 未配对调用 `/api/*`；配对后提交「换个场景」立刻切后台断网 10 秒再回前台。 | 未配对拒绝访问返回 401；回前台后按原 `requestId` 取回已生成结果，不重复发起上游模型计费。 |
