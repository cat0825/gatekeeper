// Gatekeeper.app —— session 视角的验证门禁查看器
//
// 职责边界（GOAL.md §7）：
//   Swift 侧 = 读文件 + 壳 + 导出。渲染真相源在 tools/lib/render-view.mjs，
//   这里一行 HTML 都不生成 —— 研究仓库 src/replay.mjs 就是靠「再画一套」漂掉的。
//
// 为什么点击路径上没有 node：`node -e 0` 冷启动实测 110–150ms，已超 §1 的
// 「点开 ≤ 100ms」。所以片段在构建期就渲好（tools/build-app.mjs），
// 运行时只做 read + 一次 evaluateJavaScript。
//
// 单 WKWebView 复用（§6.3）：切 session 只换 #view 的 innerHTML，
// 不重建 WebView、不重发 CSS 与字体。
//
// 编译（本机零 Xcode，只有 CommandLineTools）：
//   swiftc -parse-as-library -O Gatekeeper.swift -o Gatekeeper

import AppKit
import PDFKit
import WebKit

// MARK: - 数据模型

struct Counts: Decodable {
    let total: Int
    let allow: Int
    let observe: Int
    let deny: Int
    let rewrite: Int
    let blindSpots: Int
}

struct SessionRow: Decodable {
    let key: String
    let id: String
    let repoName: String
    let branch: String?
    let startedAt: String?
    let kind: String
    let bytes: Int
    let counts: Counts?
    let degraded: String?
    let detailIndexes: [Int]?
}

struct RepoStat: Decodable {
    let repo: String
    let sessions: Int
    let decisions: Int?
    let note: String?
}

struct Manifest: Decodable {
    let builtAt: String
    let scanMs: Int
    let repos: [RepoStat]
    let sessions: [SessionRow]
}

// MARK: - 资源定位

enum Res {
    /// 优先 bundle 内的 Resources/data，其次开发目录 —— 这样 `swift Gatekeeper.swift`
    /// 直接跑和装进 .app 跑走同一套代码。
    static func dataDir() -> URL? {
        if let r = Bundle.main.resourceURL {
            let inBundle = r.appendingPathComponent("data", isDirectory: true)
            if FileManager.default.fileExists(atPath: inBundle.appendingPathComponent("index.json").path) {
                return inBundle
            }
        }
        let cwd = URL(fileURLWithPath: FileManager.default.currentDirectoryPath)
        for candidate in ["out/app-data", "../out/app-data"] {
            let u = cwd.appendingPathComponent(candidate, isDirectory: true)
            if FileManager.default.fileExists(atPath: u.appendingPathComponent("index.json").path) {
                return u
            }
        }
        return nil
    }
}

// MARK: - 列表单元格

/// 一行 = 一个 (仓库, session)。徽标只显示「非多数态」的数量：
/// allow 占 86%，把它做成大数字是噪音（§5.4）。
final class SessionCell: NSTableCellView {
    private let title = NSTextField(labelWithString: "")
    private let sub = NSTextField(labelWithString: "")
    private let badge = NSTextField(labelWithString: "")

    override init(frame: NSRect) {
        super.init(frame: frame)
        title.font = .systemFont(ofSize: 12.5, weight: .medium)
        title.textColor = NSColor(white: 0.98, alpha: 1)
        sub.font = .monospacedSystemFont(ofSize: 10.5, weight: .regular)
        sub.textColor = NSColor(white: 0.45, alpha: 1)
        badge.font = .monospacedSystemFont(ofSize: 10.5, weight: .semibold)
        badge.alignment = .right

        for v in [title, sub, badge] {
            v.translatesAutoresizingMaskIntoConstraints = false
            v.lineBreakMode = .byTruncatingTail
            addSubview(v)
        }
        NSLayoutConstraint.activate([
            title.leadingAnchor.constraint(equalTo: leadingAnchor, constant: 10),
            title.topAnchor.constraint(equalTo: topAnchor, constant: 6),
            title.trailingAnchor.constraint(lessThanOrEqualTo: badge.leadingAnchor, constant: -6),
            sub.leadingAnchor.constraint(equalTo: leadingAnchor, constant: 10),
            sub.topAnchor.constraint(equalTo: title.bottomAnchor, constant: 2),
            sub.trailingAnchor.constraint(lessThanOrEqualTo: trailingAnchor, constant: -8),
            badge.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -10),
            badge.centerYAnchor.constraint(equalTo: title.centerYAnchor),
        ])
    }

    required init?(coder: NSCoder) { fatalError() }

    func fill(_ row: SessionRow) {
        title.stringValue = "\(row.repoName)  \(row.id.prefix(8))"
        let when = (row.startedAt ?? "").replacingOccurrences(of: "T", with: " ").prefix(16)
        if let c = row.counts {
            let blocked = c.deny + c.rewrite
            sub.stringValue = "\(when)  ·  \(c.total) 决策"
            if c.blindSpots > 0 {
                // 盲区是工具自己的缺陷，优先级高于普通 deny，单独标出来
                badge.stringValue = "盲区 \(c.blindSpots)"
                badge.textColor = NSColor(srgbRed: 0.941, green: 0.694, blue: 0, alpha: 1)  // #f0b100
            } else if blocked > 0 {
                badge.stringValue = "拦 \(blocked)"
                badge.textColor = NSColor(srgbRed: 1, green: 0.125, blue: 0.337, alpha: 1)  // #ff2056
            } else {
                badge.stringValue = "全放行"
                badge.textColor = NSColor(white: 0.35, alpha: 1)
            }
        } else {
            sub.stringValue = "\(when)  ·  \(row.degraded ?? "不出判定")"
            badge.stringValue = "—"
            badge.textColor = NSColor(white: 0.32, alpha: 1)
        }
    }
}

// MARK: - 主控制器

final class MainController: NSViewController {
    private let dataDir: URL
    private var manifest: Manifest
    private var rows: [SessionRow] = []

    private let table = NSTableView()
    private var web: WKWebView!
    private let status = NSTextField(labelWithString: "")
    private let search = NSSearchField()

    /// 屏 3 的返回栈。只存 key + 片段路径，不存 HTML —— 片段随时可重读，缓存它只是占内存
    private var backStack: [URL] = []
    private var currentSession: SessionRow?
    private var webReady = false

    init(dataDir: URL, manifest: Manifest) {
        self.dataDir = dataDir
        self.manifest = manifest
        self.rows = manifest.sessions
        super.init(nibName: nil, bundle: nil)
    }

    required init?(coder: NSCoder) { fatalError() }

    override func loadView() {
        let split = NSSplitView()
        split.isVertical = true
        split.dividerStyle = .thin

        // ── 左：列表 ──
        let left = NSView()
        left.wantsLayer = true
        left.layer?.backgroundColor = NSColor(srgbRed: 0.071, green: 0.071, blue: 0.071, alpha: 1).cgColor  // #121212

        search.placeholderString = "过滤仓库或 session"
        search.target = self
        search.action = #selector(filterChanged)
        search.translatesAutoresizingMaskIntoConstraints = false

        let col = NSTableColumn(identifier: .init("s"))
        col.width = 300
        table.addTableColumn(col)
        table.headerView = nil
        table.rowHeight = 42
        table.backgroundColor = .clear
        table.selectionHighlightStyle = .regular
        table.dataSource = self
        table.delegate = self
        table.target = self
        table.action = #selector(rowClicked)

        let scroll = NSScrollView()
        scroll.documentView = table
        scroll.hasVerticalScroller = true
        scroll.drawsBackground = false
        scroll.translatesAutoresizingMaskIntoConstraints = false

        status.font = .monospacedSystemFont(ofSize: 10, weight: .regular)
        status.textColor = NSColor(white: 0.4, alpha: 1)
        status.translatesAutoresizingMaskIntoConstraints = false
        status.lineBreakMode = .byTruncatingTail

        left.addSubview(search)
        left.addSubview(scroll)
        left.addSubview(status)
        NSLayoutConstraint.activate([
            search.topAnchor.constraint(equalTo: left.topAnchor, constant: 8),
            search.leadingAnchor.constraint(equalTo: left.leadingAnchor, constant: 8),
            search.trailingAnchor.constraint(equalTo: left.trailingAnchor, constant: 8),
            scroll.topAnchor.constraint(equalTo: search.bottomAnchor, constant: 8),
            scroll.leadingAnchor.constraint(equalTo: left.leadingAnchor),
            scroll.trailingAnchor.constraint(equalTo: left.trailingAnchor),
            scroll.bottomAnchor.constraint(equalTo: status.topAnchor, constant: -4),
            status.leadingAnchor.constraint(equalTo: left.leadingAnchor, constant: 10),
            status.trailingAnchor.constraint(equalTo: left.trailingAnchor, constant: -8),
            status.bottomAnchor.constraint(equalTo: left.bottomAnchor, constant: -7),
        ])

        // ── 右：单个 WKWebView，全程复用 ──
        let cfg = WKWebViewConfiguration()
        cfg.suppressesIncrementalRendering = false
        // 非持久化存储：内容全是本地片段，没有 cookie/localStorage 要留，
        // 也就不必让 WebKit 维护磁盘缓存与相应的内存索引
        cfg.websiteDataStore = .nonPersistent()
        // 片段里的下钻链接走这个通道回到 Swift，不用 URL 导航（导航会重载整个外壳）
        let ucc = WKUserContentController()
        ucc.add(self, name: "nav")
        cfg.userContentController = ucc
        web = WKWebView(frame: .zero, configuration: cfg)
        web.navigationDelegate = self
        web.setValue(false, forKey: "drawsBackground")

        split.addArrangedSubview(left)
        split.addArrangedSubview(web)
        left.setFrameSize(NSSize(width: 320, height: 800))

        self.view = split
        refreshStatus()
    }

    override func viewDidAppear() {
        super.viewDidAppear()
        loadShell()
        if !rows.isEmpty {
            table.selectRowIndexes([0], byExtendingSelection: false)
            show(session: rows[0])
        }
        startWatching()
        if benching { runBench() }
        if verifying { runVerify() }
        if watchTest {
            print("WATCH armed"); fflush(stdout)
            // 20s 后自杀，留足外部 touch 的时间
            DispatchQueue.main.asyncAfter(deadline: .now() + 20) {
                print("WATCH total=\(self.staleCount)"); fflush(stdout)
                NSApp.terminate(nil)
            }
        }
    }

    /// --bench：连切 20 个 session 并打印每次耗时，最后报内存与统计。
    /// §1 产物 4 的两条（点开 ≤ 100ms / 连切 20 个无增长）都得能自动跑出来。

    /// --verify：每个仓库取一个代表 session，注入后回读 DOM 文本，
    /// 验证屏 2 真的画出了东西 —— 「数据对」不等于「界面显示对」。
    private func runVerify() {
        var seen = Set<String>()
        var picks: [SessionRow] = []
        for r in rows where !seen.contains(r.repoName) {
            seen.insert(r.repoName); picks.append(r)
        }
        // 再补一个「有拦有盲区」的 session：每仓库第一条常是全放行，
        // .blk 为 0 是真实的（只画非多数态），但那样就没验到丰富路径。
        func blocked(_ r: SessionRow) -> Int {
            guard let c = r.counts else { return 0 }
            return c.deny + c.rewrite
        }
        if let rich = rows.filter({ blocked($0) > 0 }).max(by: { blocked($0) < blocked($1) }),
           !picks.contains(where: { $0.key == rich.key }) {
            picks.append(rich)
        }
        var i = 0
        func step() {
            guard i < picks.count else {
                print("VERIFY done"); fflush(stdout)
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) { NSApp.terminate(nil) }
                return
            }
            let row = picks[i]; i += 1
            show(session: row)
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.9) {
                self.web.evaluateJavaScript("""
                (() => {
                  const v = document.getElementById("view");
                  const h1 = v.querySelector("h1");
                  return JSON.stringify({
                    h1: h1 ? h1.textContent : null,
                    blk: v.querySelectorAll(".blk").length,
                    cards: v.querySelectorAll(".card").length,
                    honest: v.querySelectorAll(".honest").length,
                    chars: v.textContent.trim().length
                  });
                })()
                """) { res, _ in
                    let judged = row.counts != nil ? "判定\(row.counts!.total)" : "降级"
                    print("VERIFY \(row.repoName) [\(judged)] -> \(res as? String ?? "nil")")
                    fflush(stdout)
                    step()
                }
            }
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 1.2, execute: step)
    }

    private func runBench() {
        let judged = manifest.sessions.filter { $0.counts != nil }
        guard !judged.isEmpty else { return }
        // 大的排前面：最坏情况才是验收口径
        let order = judged.sorted { ($0.counts?.total ?? 0) > ($1.counts?.total ?? 0) }
        var seq: [SessionRow] = []
        while seq.count < 20 { seq.append(contentsOf: order) }
        seq = Array(seq.prefix(20))

        var i = 0
        func step() {
            guard i < seq.count else {
                let s = benchSamples
                let sorted = s.sorted()
                let p50 = sorted.isEmpty ? 0 : sorted[sorted.count / 2]
                let worst = sorted.last ?? 0
                print(String(format: "BENCH n=%d p50=%.1fms worst=%.1fms", s.count, p50, worst))
                print("BENCH done")
                // 自己退出：bench 是无人值守跑的，留着进程等 kill 会让调用方卡住
                fflush(stdout)
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) { NSApp.terminate(nil) }
                return
            }
            let row = seq[i]; i += 1
            show(session: row)
            if benchSlow {
                // 自报内存：外部 AppleScript 读不到选中行，无法从进程外证明「确实切了」。
                // 由 app 自己打印「第几次 + 当前 footprint」，切换与内存就绑在同一条证据上。
                print(String(format: "MEM step=%d key=%@ footprint=%.1fMB",
                             i, String(row.key.suffix(12)) as NSString, Self.selfFootprintMB()))
            }
            DispatchQueue.main.asyncAfter(deadline: .now() + (benchSlow ? 1.3 : 0.4), execute: step)
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 1.2, execute: step)
    }

    private func loadShell() {
        let shell = dataDir.appendingPathComponent("shell.html")
        // readAccessTo 给整个 data 目录：外壳里没有外链，但片段路径要能读
        web.loadFileURL(shell, allowingReadAccessTo: dataDir)
    }

    /// 预热：首次注入实测 127–176ms，之后同一片段 23–35ms。差值是首帧合成 +
    /// 两套字体首次上栅格 + 首次大批量布局，与片段字节数无关（最慢的一次反而是
    /// 11.7 KB 的最小片段，「第几次」才是变量）。
    ///
    /// 样本用 JS 循环现造，不读真片段：真片段（97 KB / 550 条决策）当预热样本时
    /// 实测把峰值推到 86.3 MB 破了 80 MB 预算。但样本也不能太小 —— 只放几个节点
    /// 时首个大片段仍要 100.1ms，因为大批量布局的钱没提前付。
    /// 现在按屏 2 的真实结构造 220 行（实测最大片段 75 个 .blk + 200 条刻度），
    /// 字符串在 JS 里生成、用完即弃，不占常驻内存。
    private func prewarm(_ done: (() -> Void)? = nil) {
        guard !didPrewarm else { done?(); return }
        didPrewarm = true
        let t0 = Date()
        web.evaluateJavaScript("""
        (() => {
          const d = document.createElement("div");
          d.style.cssText = "position:absolute;left:-99999px;top:0;width:1200px";
          const marks = ["ok", "warn", "err"];
          let s = "";
          // 决策块：三态各碰一遍，形状 + 符号 + 等宽枚举名都要进布局
          for (let i = 0; i < 220; i++) {
            const m = marks[i % 3];
            s += '<div class="blk blk-deny"><span class="ix mono">' + i + '</span>'
              + '<span class="why"><span class="dot dot-' + m + '">'
              + '<i class="dot-i dot-i-' + m + '"></i></span>'
              + '<b class="mk mk-' + m + '">✓</b><span>warmup sample text</span></span>'
              + '<span class="cm mono">npm test — vitest run tests/unit</span>'
              + '<span class="rc mono">test_execution_budget_exceeded</span></div>';
          }
          // 刻度与图形通道
          let t = "";
          for (let i = 0; i < 200; i++) t += i % 7 === 0 ? '<i class="tk-obs"></i>' : "<i></i>";
          let g = "";
          for (let i = 0; i < 40; i++) g += '<i class="seg-on seg-ok"></i><i></i>';
          d.innerHTML = '<div class="card pb"><div class="hd"><h2>warmup</h2>'
            + '<span class="n c3 mono">0123456789</span></div>'
            + '<div class="inset"><div class="c2 mono">0123456789 ABCDEFGHIJ abcdefghij</div></div>'
            + s + '<span class="ticks">' + t + '</span><span class="segs">' + g + '</span>'
            + '<span class="badge badge-warn"><b class="badge-m">!</b>WARM</span></div>';
          document.body.appendChild(d);
          void d.offsetHeight;
          requestAnimationFrame(() => d.remove());
        })()
        """) { [weak self] _, _ in
            if self?.benching == true {
                print(String(format: "PREWARM %.1fms", Date().timeIntervalSince(t0) * 1000))
                fflush(stdout)
            }
            done?()
        }
    }

    private var didPrewarm = false

    private func refreshStatus() {
        let judged = rows.filter { $0.counts != nil }.count
        let total = rows.reduce(0) { $0 + ($1.counts?.total ?? 0) }
        status.stringValue = "\(rows.count) session · \(judged) 出判定 · \(total) 决策 · 扫描 \(manifest.scanMs)ms"
    }

    @objc private func filterChanged() {
        let q = search.stringValue.trimmingCharacters(in: .whitespaces).lowercased()
        rows = q.isEmpty ? manifest.sessions : manifest.sessions.filter {
            $0.repoName.lowercased().contains(q) || $0.id.lowercased().contains(q)
        }
        table.reloadData()
        refreshStatus()
    }

    @objc private func rowClicked() {
        let r = table.selectedRow
        guard r >= 0, r < rows.count else { return }
        backStack.removeAll()
        show(session: rows[r])
    }

    // MARK: 渲染

    /// 屏 2。片段已是成品 HTML，这里只负责把它塞进复用的 WebView。
    private func show(session row: SessionRow) {
        currentSession = row
        if row.counts == nil {
            // 降级路径：不编判定，直接说明为什么没有（§8.5）
            let why = (row.degraded ?? "不出判定")
            inject(html: """
            <div class="wrap"><div class="top"><div class="meta">
            <h1>\(escapeHTML(row.repoName))</h1>
            <div class="c2 dim mono">session \(escapeHTML(String(row.id.prefix(8))))</div>
            </div></div>
            <div class="card pb"><div class="inset honest">
            <div><b>不出判定</b> —— \(escapeHTML(why))</div>
            <div class="dim2">各档命令只能来自仓库自己的声明。合成一份规则会让 transcript 里
            看起来像验证，而那正是这套策略要抓的失败。</div>
            </div></div></div>
            """)
            return
        }
        let frag = dataDir.appendingPathComponent("s/\(row.key).html")
        inject(file: frag)
    }

    /// 屏 3。片段名是决策的 index，构建期已生成。
    private func showDetail(index: Int) {
        guard let row = currentSession else { return }
        let f = dataDir.appendingPathComponent("s/\(row.key).d/\(index).html")
        guard FileManager.default.fileExists(atPath: f.path) else { return }
        backStack.append(dataDir.appendingPathComponent("s/\(row.key).html"))
        inject(file: f)
    }

    private func inject(file: URL) {
        // 用 mappedIfSafe 读片段：最大片段 ~100 KB，走 mmap 省掉一次堆拷贝。
        // 语料侧（index.json）用同一种读法，口径统一。
        guard let data = try? Data(contentsOf: file, options: .mappedIfSafe),
              let html = String(data: data, encoding: .utf8) else { return }
        inject(html: html)
    }

    private func inject(html: String) {
        guard webReady else {
            // 外壳还没 ready，记下来等 didFinish 再放
            pendingHTML = html
            return
        }
        // 片段经 JSON 数组编码后注入：JSONEncoder 已处理引号、换行、U+2028/2029，
        // 自己再拼一遍转义只会双重转义
        guard let payload = try? JSONEncoder().encode([html]),
              let literal = String(data: payload, encoding: .utf8) else { return }

        // 点击延迟自测：--bench 时把每次注入的耗时打到 stdout。
        // 「点开 ≤ 100ms」必须能被测量，不能只靠架构上「应该很快」的推断。
        let t0 = benching ? DispatchTime.now().uptimeNanoseconds : 0
        web.evaluateJavaScript("window.__show(\(literal)[0])") { [weak self] _, _ in
            guard let self, self.benching else { return }
            let ms = Double(DispatchTime.now().uptimeNanoseconds - t0) / 1_000_000
            let n = Double(html.utf8.count) / 1024
            print(String(format: "SWITCH %.1fms  %.1f KB", ms, n))
            self.benchSamples.append(ms)
        }
    }

    let benching = ProcessInfo.processInfo.arguments.contains("--bench")
        || ProcessInfo.processInfo.arguments.contains("--bench-slow")
    /// 慢速模式：切换间隔 > 入场动画时长（1.15s），测「真人节奏」下的稳态。
    /// --bench 的 400ms 间隔会让动画排队，实测把峰值推到 85.5 MB，那是压测不是稳态。
    let benchSlow = ProcessInfo.processInfo.arguments.contains("--bench-slow")
    /// 验收模式：逐个仓库各挑一个 session 渲染，把 DOM 里的关键文本回读出来。
    /// 「数据对」不等于「界面显示对」—— 这条路径证明后者。
    let verifying = ProcessInfo.processInfo.arguments.contains("--verify")
    /// FSEvents 自测：打印每次 corpusChanged 与当时的状态栏文案，
    /// 由外部脚本 touch 语料目录来驱动。
    let watchTest = ProcessInfo.processInfo.arguments.contains("--watch-test")
    var benchSamples: [Double] = []

    private var pendingHTML: String?

    private func escapeHTML(_ s: String) -> String {
        s.replacingOccurrences(of: "&", with: "&amp;")
            .replacingOccurrences(of: "<", with: "&lt;")
            .replacingOccurrences(of: ">", with: "&gt;")
            .replacingOccurrences(of: "\"", with: "&quot;")
    }

    // MARK: FSEvents 增量

    private var stream: FSEventStreamRef?

    /// 监听 session 语料目录。语料变了不自动重扫（重扫要跑 node，是秒级的事），
    /// 只把「有新数据」这件事告诉用户，由 ⌘R 决定何时付这个钱。
    func startWatching() {
        let paths = [
            "\(NSHomeDirectory())/.claude/projects",
            "\(NSHomeDirectory())/.codex/sessions",
        ].filter { FileManager.default.fileExists(atPath: $0) }
        guard !paths.isEmpty else { return }

        var ctx = FSEventStreamContext(
            version: 0,
            info: Unmanaged.passUnretained(self).toOpaque(),
            retain: nil, release: nil, copyDescription: nil)

        let cb: FSEventStreamCallback = { _, info, _, _, _, _ in
            guard let info else { return }
            let me = Unmanaged<MainController>.fromOpaque(info).takeUnretainedValue()
            DispatchQueue.main.async { me.corpusChanged() }
        }

        // 2 秒合并窗口：agent 写 transcript 是高频小写入，逐次回调只是空转
        guard let s = FSEventStreamCreate(
            nil, cb, &ctx, paths as CFArray,
            FSEventStreamEventId(kFSEventStreamEventIdSinceNow), 2.0,
            FSEventStreamCreateFlags(kFSEventStreamCreateFlagNoDefer)) else { return }
        stream = s
        FSEventStreamSetDispatchQueue(s, DispatchQueue.main)
        FSEventStreamStart(s)
    }

    private func corpusChanged() {
        staleCount += 1
        status.stringValue = "语料有 \(staleCount) 次变动 · ⌘R 重新扫描"
        if watchTest {
            print("WATCH fired n=\(staleCount) status=\(status.stringValue)")
            fflush(stdout)
        }
    }

    private var staleCount = 0

    // MARK: 命令

    @objc func reload() {
        // ⌘R：重跑构建器拿新数据。这是唯一会起 node 的路径，且是显式触发，不在点击路径上
        status.stringValue = "重新扫描中…"
        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            guard let self else { return }
            let ok = Self.runBuilder()
            DispatchQueue.main.async {
                if ok, let m = Self.loadManifest(self.dataDir) {
                    self.manifest = m
                    self.staleCount = 0
                    self.filterChanged()
                    if let cur = self.currentSession,
                       let same = m.sessions.first(where: { $0.key == cur.key }) {
                        self.show(session: same)
                    }
                } else {
                    self.status.stringValue = "重扫失败：构建器未跑通"
                }
            }
        }
    }

    @objc func exportPDF() {
        guard let row = currentSession else { return }
        let panel = NSSavePanel()
        panel.nameFieldStringValue = "gatekeeper-\(row.repoName)-\(row.id.prefix(8)).pdf"
        panel.begin { [weak self] resp in
            guard resp == .OK, let url = panel.url, let self else { return }
            self.writePDF(to: url) { _ in }
        }
    }

    /// 出 PDF 的实际动作，与「选哪个路径」分开：存盘位置来自面板还是来自参数
    /// 不该影响渲染路径，拆开后 --cmd-test 能走同一条真实路径而不是模拟。
    ///
    /// 三件事必须自己做，`WKPDFConfiguration` 都不管：
    ///  1. 它不套 `@media print`，直接拍屏幕媒介 —— 暗色底会整片印出来，
    ///     而打印规则里判定色和图表色系是要换成对白底有对比度的那一套的。
    ///     WebKit 没有强制媒介的 API，靠 `.print-media` 类重放同一批规则。
    ///  2. 它不分页，实测出来是单页 373 × 7182 pt 的长条。
    ///  3. `cfg.rect` 的单位是 CSS px，出来的页面尺寸就等于 rect 尺寸 ——
    ///     所以想要真 A4，必须让内容按 A4 的宽度排版，而不是事后缩放。
    ///     导出期间把 WebView 宽度顶到 A4 横向宽，导完还原。
    func writePDF(to url: URL, completion: @escaping (Bool) -> Void) {
        let pageW: CGFloat = 841.92, pageH: CGFloat = 595.92   // A4 横向 @72dpi
        let restoreFrame = web.frame
        let restoreAuto = web.translatesAutoresizingMaskIntoConstraints
        // 脱离约束系统改尺寸，导完恢复；split 会在还原后重新布局
        web.translatesAutoresizingMaskIntoConstraints = true
        web.frame = CGRect(x: 0, y: 0, width: pageW, height: pageH)

        func finish(_ ok: Bool) {
            // 打印类和临时字体表都要摘掉，否则导出一次之后屏幕上就一直是白底系统字
            web.evaluateJavaScript("""
            document.documentElement.classList.remove('print-media');
            document.getElementById('pdffont')?.remove();
            """)
            web.translatesAutoresizingMaskIntoConstraints = restoreAuto
            web.frame = restoreFrame
            web.needsLayout = true
            completion(ok)
        }

        // 导出时换系统字体，而不是页面里内联的 Inter / JB 子集。
        //
        // 原因是 WebKit 出 PDF 时把内联 woff2 子集按 TrueType + WinAnsi 重编码，
        // 而子集的 glyph id 跟 WinAnsi 码位对不上，`pdftotext` 读出来是
        // `cognitive)terrain` / `docs/design*md`、数字变标点。换系统字体后
        // 同一条路径读出的是 `cognitive-terrain` / `docs/design-md`（实测）。
        //
        // 打印件的价值在于「能被搜、能被核对」——判定枚举名必须读得出来，
        // 字形与屏幕完全一致是次要的。CLI 的 gatekeeper-print.pdf 走
        // headless Chromium，出的是带正确 ToUnicode 的 Type 3，不受这个影响。
        // 想看屏幕字形的原样，加 --pdf-inline-font。
        let keepInline = ProcessInfo.processInfo.arguments.contains("--pdf-inline-font")
        let fontOverride = keepInline ? "" :
            "(()=>{let s=document.getElementById('pdffont')||document.createElement('style');"
            + "s.id='pdffont';s.textContent="
            + "'body,body *{font-family:-apple-system,Helvetica,sans-serif!important}"
            + ".mono,.mono *{font-family:Menlo,monospace!important}';"
            + "document.head.appendChild(s)})();"
        web.evaluateJavaScript("document.documentElement.classList.add('print-media'); \(fontOverride) 1") { [weak self] _, _ in
            guard let self else { completion(false); return }
            // 让布局在新宽度下落定再量高度，否则量到的是旧宽度的高度
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.25) {
                self.web.evaluateJavaScript("document.body.scrollHeight") { h, _ in
                    let contentH = max((h as? CGFloat) ?? pageH, 1)
                    let pages = max(1, Int(ceil(contentH / pageH)))
                    var datas: [Data] = []
                    func slice(_ i: Int) {
                        guard i < pages else {
                            guard let merged = Self.mergePDFs(datas),
                                  (try? merged.write(to: url)) != nil else { finish(false); return }
                            finish(true)
                            return
                        }
                        let top = CGFloat(i) * pageH
                        // 必须先把这一段滚进视口再截。WebKit 只栅格化视口附近的内容，
                        // 直接给 rect 一个远处的 y，出来的是空白页 ——
                        // 实测 16 页只有 969 字符，75 条决策全丢了。
                        self.web.evaluateJavaScript("window.scrollTo(0, \(Int(top))); 1") { _, _ in
                            DispatchQueue.main.asyncAfter(deadline: .now() + 0.12) {
                                let cfg = WKPDFConfiguration()
                                cfg.rect = CGRect(x: 0, y: top,
                                                  width: pageW,
                                                  height: min(pageH, contentH - top))
                                self.web.createPDF(configuration: cfg) { result in
                                    if case .success(let d) = result { datas.append(d) }
                                    slice(i + 1)
                                }
                            }
                        }
                    }
                    slice(0)
                }
            }
        }
    }

    /// 把逐页 PDF 并成一份。PDFKit 在系统里，不引依赖。
    static func mergePDFs(_ parts: [Data]) -> Data? {
        guard !parts.isEmpty else { return nil }
        let out = PDFDocument()
        var n = 0
        for d in parts {
            guard let doc = PDFDocument(data: d) else { continue }
            for i in 0..<doc.pageCount {
                guard let pg = doc.page(at: i) else { continue }
                out.insert(pg, at: n); n += 1
            }
        }
        return n > 0 ? out.dataRepresentation() : nil
    }

    @objc func goBack() {
        guard let prev = backStack.popLast() else { return }
        inject(file: prev)
    }

    /// 自身物理内存足迹。与 `footprint -p` 同源（TASK_VM_INFO.phys_footprint），
    /// 只是不用起子进程 —— 起子进程本身会污染测量。
    static func selfFootprintMB() -> Double {
        var info = task_vm_info_data_t()
        var count = mach_msg_type_number_t(MemoryLayout<task_vm_info_data_t>.size / MemoryLayout<natural_t>.size)
        let kr = withUnsafeMutablePointer(to: &info) {
            $0.withMemoryRebound(to: integer_t.self, capacity: Int(count)) {
                task_info(mach_task_self_, task_flavor_t(TASK_VM_INFO), $0, &count)
            }
        }
        guard kr == KERN_SUCCESS else { return -1 }
        return Double(info.phys_footprint) / 1_048_576
    }

    static func runBuilder() -> Bool {
        // node 路径不假设在 PATH 里：Finder 启动的 app 拿不到 shell 的 PATH
        let candidates = ["/opt/homebrew/bin/node", "/usr/local/bin/node", "/usr/bin/node"]
        guard let node = candidates.first(where: { FileManager.default.isExecutableFile(atPath: $0) }),
              let builder = Self.builderPath() else { return false }
        let p = Process()
        p.executableURL = URL(fileURLWithPath: node)
        p.arguments = [builder.path]
        p.currentDirectoryURL = builder.deletingLastPathComponent().deletingLastPathComponent()
        p.standardOutput = FileHandle.nullDevice
        // stderr 留着：早先丢进 nullDevice，⌘R 挂掉时只看到「构建器未跑通」，
        // 真正的原因（bundle 里缺字体子集，subset-fonts.py 退出码 2）完全不可见。
        let err = Pipe()
        p.standardError = err
        do { try p.run() } catch { return false }
        let errData = err.fileHandleForReading.readDataToEndOfFile()
        p.waitUntilExit()
        if p.terminationStatus != 0 {
            let msg = String(data: errData, encoding: .utf8) ?? ""
            FileHandle.standardError.write(Data("runBuilder 失败 status=\(p.terminationStatus)\n\(msg)".utf8))
            return false
        }
        return true
    }

    static func builderPath() -> URL? {
        let dev = URL(fileURLWithPath: FileManager.default.currentDirectoryPath)
            .appendingPathComponent("tools/build-app.mjs")
        if FileManager.default.fileExists(atPath: dev.path) { return dev }
        if let r = Bundle.main.resourceURL {
            let inBundle = r.appendingPathComponent("tools/build-app.mjs")
            if FileManager.default.fileExists(atPath: inBundle.path) { return inBundle }
        }
        return nil
    }

    static func loadManifest(_ dir: URL) -> Manifest? {
        // mappedIfSafe：index.json 现在只有 12 KB，但语料侧的读法要一致，
        // 免得以后把大文件塞进来时忘了改
        guard let data = try? Data(contentsOf: dir.appendingPathComponent("index.json"),
                                   options: .mappedIfSafe) else { return nil }
        return try? JSONDecoder().decode(Manifest.self, from: data)
    }
}

// MARK: - 表格

extension MainController: NSTableViewDataSource, NSTableViewDelegate {
    func numberOfRows(in tableView: NSTableView) -> Int { rows.count }

    func tableView(_ t: NSTableView, viewFor col: NSTableColumn?, row: Int) -> NSView? {
        let id = NSUserInterfaceItemIdentifier("cell")
        let cell = t.makeView(withIdentifier: id, owner: self) as? SessionCell ?? {
            let c = SessionCell(frame: .zero)
            c.identifier = id
            return c
        }()
        cell.fill(rows[row])
        return cell
    }

    func tableView(_ t: NSTableView, rowViewForRow row: Int) -> NSTableRowView? {
        let v = NSTableRowView()
        v.isEmphasized = false
        return v
    }
}

// MARK: - WebView 回调

extension MainController: WKNavigationDelegate, WKScriptMessageHandler {
    func webView(_ w: WKWebView, didFinish nav: WKNavigation!) {
        webReady = true
        // 顺序要紧：先付掉首帧、字体上栅格、首次大批量布局的钱，再放真正要显示的片段。
        // 而且必须等预热真的做完再注入 —— 早先版本两者同一 turn 发出，预热反过来
        // 跟首批切换抢主线程，实测把第 2 次切换推到 206ms。
        let html = pendingHTML
        pendingHTML = nil
        prewarm { [weak self] in
            guard let self, let html else { return }
            // 再等两帧确保预热那帧已合成、离屏节点已摘掉
            self.web.evaluateJavaScript("new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))") { _, _ in
                self.inject(html: html)
            }
        }
    }

    func userContentController(_ ucc: WKUserContentController, didReceive msg: WKScriptMessage) {
        guard let body = msg.body as? [String: Any] else { return }
        if let idx = body["detail"] as? Int {
            showDetail(index: idx)
        } else if body["back"] != nil {
            goBack()
        }
    }
}

// MARK: - AppDelegate

final class AppDelegate: NSObject, NSApplicationDelegate {
    var window: NSWindow!
    var controller: MainController?

    func applicationDidFinishLaunching(_ n: Notification) {
        guard let dir = Res.dataDir(), let manifest = MainController.loadManifest(dir) else {
            let a = NSAlert()
            a.messageText = "找不到数据"
            a.informativeText = "先跑 node tools/build-app.mjs 生成 out/app-data/。"
            a.runModal()
            NSApp.terminate(nil)
            return
        }

        let c = MainController(dataDir: dir, manifest: manifest)
        controller = c

        window = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 1280, height: 860),
            styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView],
            backing: .buffered, defer: false)
        window.title = "Gatekeeper"
        window.titlebarAppearsTransparent = true
        window.backgroundColor = NSColor(srgbRed: 0.071, green: 0.071, blue: 0.071, alpha: 1)
        window.contentViewController = c
        // 顺序要紧：赋 contentViewController 会让窗口缩到 controller.view 的固有尺寸，
        // 而 MainController 的 view 没有固有尺寸 —— 实测窗口塌成 293×64 pt。
        // 所以 setFrame 必须在赋 controller 之后。
        window.setContentSize(NSSize(width: 1280, height: 860))
        window.minSize = NSSize(width: 900, height: 600)
        window.center()
        window.makeKeyAndOrderFront(nil)

        NSApp.mainMenu = buildMenu()
        NSApp.setActivationPolicy(.regular)
        NSApp.activate(ignoringOtherApps: true)
    }

    private func buildMenu() -> NSMenu {
        let root = NSMenu()

        let appItem = NSMenuItem()
        let appMenu = NSMenu()
        appMenu.addItem(withTitle: "关于 Gatekeeper", action: nil, keyEquivalent: "")
        appMenu.addItem(.separator())
        appMenu.addItem(withTitle: "退出", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        appItem.submenu = appMenu
        root.addItem(appItem)

        let viewItem = NSMenuItem()
        let viewMenu = NSMenu(title: "视图")
        let r = NSMenuItem(title: "重新扫描", action: #selector(MainController.reload), keyEquivalent: "r")
        r.target = controller
        viewMenu.addItem(r)
        let e = NSMenuItem(title: "导出 PDF", action: #selector(MainController.exportPDF), keyEquivalent: "e")
        e.target = controller
        viewMenu.addItem(e)
        viewMenu.addItem(.separator())
        let b = NSMenuItem(title: "返回", action: #selector(MainController.goBack), keyEquivalent: "[")
        b.target = controller
        viewMenu.addItem(b)
        viewItem.submenu = viewMenu
        root.addItem(viewItem)

        return root
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ a: NSApplication) -> Bool { true }
}

// MARK: - main

@main
enum Main {
    static func main() {
        let app = NSApplication.shared
        let delegate = AppDelegate()
        app.delegate = delegate
        app.run()
    }
}
