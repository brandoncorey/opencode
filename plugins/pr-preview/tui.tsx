import { Plugin, usePlugin } from "@opencode/plugin/tui"
import type { PanelInput } from "@opencode/plugin/tui/context"
import { createEffect, createMemo, createSignal, For, on, onCleanup, Show } from "solid-js"
import { execFile } from "node:child_process"

const PANEL = "pr-preview.panel"
const REFRESH_MS = 30_000
const FIELDS = [
  "number",
  "title",
  "url",
  "state",
  "isDraft",
  "author",
  "headRefName",
  "baseRefName",
  "body",
  "mergeable",
  "mergeStateStatus",
  "reviewDecision",
  "statusCheckRollup",
  "comments",
  "reviews",
  "additions",
  "deletions",
  "changedFiles",
  "files",
  "labels",
  "createdAt",
  "updatedAt",
  "mergedAt",
].join(",")

const color = {
  green: "#9ece6a",
  red: "#f7768e",
  yellow: "#e0af68",
  blue: "#7aa2f7",
  purple: "#bb9af7",
  dim: "#737aa2",
}

type SectionID = "overview" | "description" | "checks" | "reviews" | "comments" | "files"
const SECTIONS: SectionID[] = ["overview", "description", "checks", "reviews", "comments", "files"]
const DEFAULT_OPEN: Record<SectionID, boolean> = {
  overview: true,
  description: true,
  checks: true,
  reviews: false,
  comments: false,
  files: false,
}

const [target, setTarget] = createSignal<{ ref?: string; nonce: number }>({ nonce: 0 })

/** Runs the GitHub CLI in `cwd` and resolves with stdout. */
function gh(args: string[], cwd?: string): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile("gh", args, { cwd, maxBuffer: 32 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) reject(new Error(String(stderr).trim() || err.message))
      else resolve(String(stdout))
    })
  })
}

/** Writes `text` to the system clipboard using the platform's clipboard CLI. */
function copyToClipboard(text: string): Promise<void> {
  const [cmd, args] =
    process.platform === "darwin"
      ? ["pbcopy", []]
      : process.platform === "win32"
        ? ["clip", []]
        : process.env.WAYLAND_DISPLAY
          ? ["wl-copy", []]
          : ["xclip", ["-selection", "clipboard"]]
  return new Promise((resolve, reject) => {
    const child = execFile(cmd, args as string[], (err) => (err ? reject(err) : resolve()))
    child.stdin?.end(text)
  })
}

/** Formats an ISO timestamp as a short relative age, e.g. `3h ago`. */
function ago(iso?: string) {
  if (!iso) return ""
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000)
  if (s < 60) return "just now"
  const units: [number, string][] = [
    [60 * 60 * 24 * 365, "y"],
    [60 * 60 * 24 * 30, "mo"],
    [60 * 60 * 24, "d"],
    [60 * 60, "h"],
    [60, "m"],
  ]
  for (const [size, label] of units) if (s >= size) return `${Math.floor(s / size)}${label} ago`
  return "just now"
}

/** Strips HTML that a terminal can't render: comments, images, badges, and app-only links like "Fix in Cursor". */
function clean(body: string) {
  return (body ?? "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<a\b[^>]*href="https:\/\/cursor\.com\/open[^"]*"[^>]*>[\s\S]*?<\/a>/gi, "")
    .replace(/<picture\b[\s\S]*?<\/picture>/gi, "")
    .replace(/<summary>([\s\S]*?)<\/summary>/gi, "**$1**\n")
    .replace(/<a\b[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi, (_m, href, text) => {
      const label = text.replace(/<[^>]+>/g, "").trim()
      return label ? `[${label}](${href})` : ""
    })
    .replace(/<img\b[^>]*alt="([^"]*)"[^>]*>/gi, "$1")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/?[a-z][^>]*>/gi, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/^[ \t]+$/gm, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
}

const isStale = (body?: string) => !!body?.includes("BUGBOT_REVIEW_STALE")

type Review = { id: number | string; author: string; state: string; body: string; submittedAt?: string }
type InlineComment = {
  id: number
  reviewID?: number
  replyTo?: number
  author: string
  path: string
  line?: number
  outdated: boolean
  body: string
  createdAt: string
  url: string
}

/** Fetches every page of a REST endpoint through `gh api` and flattens the result. */
async function ghPaged(path: string, cwd?: string): Promise<any[]> {
  return JSON.parse(await gh(["api", path, "--paginate", "--slurp"], cwd)).flat()
}

/** Loads reviews and their line-level comments, which `gh pr view` omits. */
async function loadReviews(url: string, cwd?: string) {
  const m = url.match(/github\.com\/([^/]+)\/([^/]+)\/pull\/(\d+)/)
  if (!m) throw new Error(`Unrecognised PR URL: ${url}`)
  const base = `repos/${m[1]}/${m[2]}/pulls/${m[3]}`
  const [reviews, comments] = await Promise.all([ghPaged(`${base}/reviews`, cwd), ghPaged(`${base}/comments`, cwd)])
  return {
    reviews: reviews.map(
      (r): Review => ({
        id: r.id,
        author: r.user?.login ?? "unknown",
        state: r.state,
        body: r.body ?? "",
        submittedAt: r.submitted_at,
      }),
    ),
    comments: comments.map(
      (c): InlineComment => ({
        id: c.id,
        reviewID: c.pull_request_review_id ?? undefined,
        replyTo: c.in_reply_to_id ?? undefined,
        author: c.user?.login ?? "unknown",
        path: c.path,
        line: c.line ?? c.original_line ?? undefined,
        outdated: c.line == null,
        body: c.body ?? "",
        createdAt: c.created_at,
        url: c.html_url,
      }),
    ),
  }
}

type Check = { name: string; state: string; url?: string }

/** Flattens GitHub's mixed CheckRun / StatusContext rollup into one shape. */
function normalizeCheck(c: any): Check {
  if (c.__typename === "StatusContext") return { name: c.context, state: c.state ?? "PENDING", url: c.targetUrl }
  const state = c.status && c.status !== "COMPLETED" ? c.status : (c.conclusion ?? "PENDING")
  return { name: c.workflowName ? `${c.workflowName} / ${c.name}` : c.name, state, url: c.detailsUrl }
}

function checkStyle(state: string): { icon: string; fg: string; bucket: "pass" | "fail" | "pending" | "skip" } {
  switch (state) {
    case "SUCCESS":
      return { icon: "✓", fg: color.green, bucket: "pass" }
    case "FAILURE":
    case "ERROR":
    case "TIMED_OUT":
    case "CANCELLED":
    case "ACTION_REQUIRED":
    case "STARTUP_FAILURE":
      return { icon: "✗", fg: color.red, bucket: "fail" }
    case "SKIPPED":
    case "NEUTRAL":
    case "STALE":
      return { icon: "–", fg: color.dim, bucket: "skip" }
    default:
      return { icon: "●", fg: color.yellow, bucket: "pending" }
  }
}

const MERGE_STATE: Record<string, [string, string]> = {
  CLEAN: ["ready to merge", color.green],
  HAS_HOOKS: ["ready to merge (with hooks)", color.green],
  UNSTABLE: ["mergeable, but checks not passing", color.yellow],
  BLOCKED: ["blocked by required reviews or checks", color.yellow],
  BEHIND: ["behind base branch", color.yellow],
  DIRTY: ["merge conflicts", color.red],
  DRAFT: ["draft", color.dim],
  UNKNOWN: ["computing…", color.dim],
}

const REVIEW_DECISION: Record<string, [string, string]> = {
  APPROVED: ["approved", color.green],
  CHANGES_REQUESTED: ["changes requested", color.red],
  REVIEW_REQUIRED: ["review required", color.yellow],
}

const REVIEW_STATE: Record<string, string> = {
  APPROVED: color.green,
  CHANGES_REQUESTED: color.red,
  COMMENTED: color.blue,
  DISMISSED: color.dim,
  PENDING: color.yellow,
}

function prState(pr: any): [string, string] {
  if (pr.state === "MERGED") return ["merged", color.purple]
  if (pr.state === "CLOSED") return ["closed", color.red]
  if (pr.isDraft) return ["draft", color.dim]
  return ["open", color.green]
}

function Row(props: { label: string; value: string; fg?: string }) {
  const ctx = usePlugin()
  return (
    <box flexDirection="row">
      <text fg={color.dim}>{props.label.padEnd(10)}</text>
      <text fg={props.fg ?? ctx.theme.text.base} wrapMode="word" flexShrink={1}>
        {props.value}
      </text>
    </box>
  )
}

function Body(props: { content: string; syntax: any }) {
  const ctx = usePlugin()
  const content = () => props.content.trim() || "_No description._"
  return (
    <Show
      when={props.syntax}
      fallback={
        <text fg={ctx.theme.text.base} wrapMode="word">
          {content()}
        </text>
      }
    >
      <markdown content={content()} syntaxStyle={props.syntax} />
    </Show>
  )
}

function PRPanel(props: { panel: PanelInput; syntax: any }) {
  const ctx = usePlugin()
  const [pr, setPR] = createSignal<any>()
  const [thread, setThread] = createSignal<{ reviews: Review[]; comments: InlineComment[] }>({
    reviews: [],
    comments: [],
  })
  const [showStale, setShowStale] = createSignal(false)
  const [error, setError] = createSignal<string>()
  const [loading, setLoading] = createSignal(false)
  const [fetchedAt, setFetchedAt] = createSignal<number>()
  const [open, setOpen] = createSignal({ ...DEFAULT_OPEN })
  const [selected, setSelected] = createSignal(0)
  let scroll: any

  const cwd = () => {
    const session: any = ctx.data.session.get(props.panel.sessionID)
    const location: any = session?.location ?? ctx.location ?? ctx.data.location.default()
    return session?.directory ?? location?.directory ?? process.cwd()
  }

  async function load() {
    if (loading()) return
    setLoading(true)
    try {
      const ref = target().ref
      const data = JSON.parse(await gh(["pr", "view", ...(ref ? [ref] : []), "--json", FIELDS], cwd()))
      try {
        setThread(await loadReviews(data.url, cwd()))
      } catch {
        setThread({
          reviews: (data.reviews ?? []).map(
            (r: any): Review => ({
              id: r.id,
              author: r.author?.login ?? "unknown",
              state: r.state,
              body: r.body ?? "",
              submittedAt: r.submittedAt,
            }),
          ),
          comments: [],
        })
      }
      setPR(data)
      setError(undefined)
      setFetchedAt(Date.now())
    } catch (e: any) {
      setError(e?.message ?? String(e))
    } finally {
      setLoading(false)
    }
  }

  createEffect(on(() => target().nonce, () => void load()))
  const timer = setInterval(() => void load(), REFRESH_MS)
  onCleanup(() => clearInterval(timer))

  const checks = createMemo(() => (pr()?.statusCheckRollup ?? []).map(normalizeCheck))
  const checkSummary = createMemo(() => {
    const counts = { pass: 0, fail: 0, pending: 0, skip: 0 }
    for (const c of checks()) counts[checkStyle(c.state).bucket]++
    const parts = [
      counts.fail && `${counts.fail} failing`,
      counts.pending && `${counts.pending} pending`,
      counts.pass && `${counts.pass} passed`,
      counts.skip && `${counts.skip} skipped`,
    ].filter(Boolean)
    const fg = counts.fail ? color.red : counts.pending ? color.yellow : color.green
    return { text: parts.join(", ") || "no checks", fg: checks().length ? fg : color.dim }
  })

  const repliesTo = createMemo(() => {
    const map = new Map<number, InlineComment[]>()
    for (const c of thread().comments)
      if (c.replyTo) map.set(c.replyTo, [...(map.get(c.replyTo) ?? []), c])
    return map
  })
  const rootComments = (reviewID: Review["id"]) =>
    thread().comments.filter((c) => !c.replyTo && c.reviewID === reviewID)
  const staleCount = createMemo(() => thread().reviews.filter((r) => isStale(r.body)).length)
  const visibleReviews = createMemo(() =>
    thread()
      .reviews.filter((r) => showStale() || !isStale(r.body))
      .filter((r) => clean(r.body) || rootComments(r.id).length || r.state !== "COMMENTED"),
  )
  const findingCount = createMemo(
    () =>
      thread().comments.filter(
        (c) => !c.replyTo && !isStale(thread().reviews.find((r) => r.id === c.reviewID)?.body),
      ).length,
  )

  const toggle = (id: SectionID) => setOpen((o) => ({ ...o, [id]: !o[id] }))
  const move = (delta: number) => {
    const next = Math.min(SECTIONS.length - 1, Math.max(0, selected() + delta))
    setSelected(next)
    scroll?.scrollChildIntoView?.(`pr-preview-${SECTIONS[next]}`, { align: "start" })
  }

  ctx.keymap.layer(() => ({
    commands: [
      { id: "pr-preview.down", title: "Scroll down", bind: "j,down", run: () => scroll?.scrollBy?.(2) },
      { id: "pr-preview.up", title: "Scroll up", bind: "k,up", run: () => scroll?.scrollBy?.(-2) },
      { id: "pr-preview.next", title: "Next section", bind: "n,tab", run: () => move(1) },
      { id: "pr-preview.prev", title: "Previous section", bind: "p,shift+tab", run: () => move(-1) },
      { id: "pr-preview.top", title: "Scroll to top", bind: "g,home", run: () => (setSelected(0), scroll?.scrollTo?.(0)) },
      {
        id: "pr-preview.bottom",
        title: "Scroll to bottom",
        bind: "shift+g,end",
        run: () => (setSelected(SECTIONS.length - 1), scroll?.scrollTo?.(Infinity)),
      },
      {
        id: "pr-preview.toggle",
        title: "Toggle section",
        bind: "return,space",
        run: () => toggle(SECTIONS[selected()]),
      },
      {
        id: "pr-preview.toggle-all",
        title: "Expand/collapse all",
        bind: "a",
        run: () => {
          const expand = !SECTIONS.every((id) => open()[id])
          setOpen(Object.fromEntries(SECTIONS.map((id) => [id, expand])) as Record<SectionID, boolean>)
        },
      },
      {
        id: "pr-preview.half-down",
        title: "Scroll down half a page",
        bind: "ctrl+d,pagedown",
        run: () => scroll?.scrollBy?.(0.5, "viewport"),
      },
      {
        id: "pr-preview.half-up",
        title: "Scroll up half a page",
        bind: "ctrl+u,pageup",
        run: () => scroll?.scrollBy?.(-0.5, "viewport"),
      },
      { id: "pr-preview.refresh", title: "Refresh PR", bind: "r", run: () => void load() },
      { id: "pr-preview.stale", title: "Show/hide stale reviews", bind: "s", run: () => setShowStale((v) => !v) },
      {
        id: "pr-preview.web",
        title: "Open PR in browser",
        bind: "o",
        run: () => {
          const url = pr()?.url
          if (!url) return
          gh(["browse", url], cwd()).catch(() => gh(["pr", "view", url, "--web"], cwd()))
        },
      },
      {
        id: "pr-preview.yank",
        title: "Copy PR link",
        bind: "yy",
        run: () => {
          const url = pr()?.url
          if (!url) return
          copyToClipboard(url)
            .then(() => ctx.ui.toast.show({ title: "PR preview", message: `Copied ${url}`, variant: "success" }))
            .catch((e) =>
              ctx.ui.toast.show({ title: "PR preview", message: `Copy failed: ${e?.message ?? e}`, variant: "error" }),
            )
        },
      },
      { id: "pr-preview.fullscreen", title: "Toggle fullscreen", bind: "f", run: props.panel.toggleFullscreen },
      { id: "pr-preview.close", title: "Close PR preview", bind: "q,escape", run: props.panel.close },
    ],
  }))

  const surface = () => (ctx.theme as any).background?.base
  const card = () => (ctx.theme as any).background?.raised?.base

  const Section = (p: { id: SectionID; title: string; summary?: string; summaryFg?: string; children: any }) => {
    const index = SECTIONS.indexOf(p.id)
    const isSelected = () => selected() === index && props.panel.focused
    return (
      <box id={`pr-preview-${p.id}`} flexDirection="column" marginTop={1}>
        <box
          flexDirection="row"
          backgroundColor={isSelected() ? card() : undefined}
          onMouseDown={() => (setSelected(index), toggle(p.id))}
        >
          <text fg={isSelected() ? color.blue : color.dim}>{isSelected() ? "› " : "  "}</text>
          <text fg={isSelected() ? color.blue : ctx.theme.text.base}>
            {`${open()[p.id] ? "▾" : "▸"} ${p.title}`}
          </text>
          <Show when={p.summary}>
            <text fg={p.summaryFg ?? color.dim}>{`  ${p.summary}`}</text>
          </Show>
        </box>
        <Show when={open()[p.id]}>
          <box
            flexDirection="column"
            marginLeft={2}
            paddingLeft={2}
            paddingRight={2}
            paddingTop={1}
            paddingBottom={1}
            backgroundColor={card()}
          >
            {p.children}
          </box>
        </Show>
      </box>
    )
  }

  return (
    <box flexDirection="column" flexGrow={1} paddingLeft={1} paddingRight={1} backgroundColor={surface()}>
      <Show
        when={pr()}
        fallback={
          <text fg={error() ? color.red : color.dim} wrapMode="word">
            {error() ?? "Loading pull request…"}
          </text>
        }
      >
        {(data) => {
          const [stateLabel, stateFg] = prState(data())
          const merge = () => MERGE_STATE[data().mergeStateStatus] ?? [String(data().mergeStateStatus ?? "unknown"), color.dim]
          const decision = () => REVIEW_DECISION[data().reviewDecision] ?? ["no review required", color.dim]
          return (
            <>
              <box
                flexDirection="column"
                flexShrink={0}
                marginTop={1}
                paddingLeft={2}
                paddingRight={2}
                paddingTop={1}
                paddingBottom={1}
                backgroundColor={card()}
              >
                <text fg={ctx.theme.text.base} wrapMode="word">
                  {`#${data().number} ${data().title}`}
                </text>
                <box flexDirection="row">
                  <text fg={stateFg}>{`[${stateLabel}] `}</text>
                  <text fg={color.blue}>{data().url}</text>
                </box>
                <text fg={error() ? color.red : color.dim}>
                  {error()
                    ? `Refresh failed: ${error()}`
                    : `${loading() ? "Refreshing…" : `Updated ${ago(new Date(fetchedAt() ?? Date.now()).toISOString())}`}  ·  j/k scroll  n/p section  enter toggle  a all  r refresh  s stale  o open  yy copy link  f full  q close`}
                </text>
              </box>
              <scrollbox ref={(r: any) => (scroll = r)} flexGrow={1} flexShrink={1} minHeight={0}>
                <Section id="overview" title="Overview" summary={merge()[0]} summaryFg={merge()[1]}>
                  <Row label="Branch" value={`${data().headRefName} → ${data().baseRefName}`} />
                  <Row label="Author" value={`@${data().author?.login ?? "unknown"}`} />
                  <Row label="Status" value={stateLabel} fg={stateFg} />
                  <Row
                    label="Merge"
                    value={`${merge()[0]}${data().mergeable === "CONFLICTING" ? " (conflicts)" : ""}`}
                    fg={merge()[1]}
                  />
                  <Row label="Reviews" value={decision()[0]} fg={decision()[1]} />
                  <Row label="CI" value={checkSummary().text} fg={checkSummary().fg} />
                  <Row
                    label="Changes"
                    value={`+${data().additions} −${data().deletions} in ${data().changedFiles} files`}
                  />
                  <Show when={data().labels?.length}>
                    <Row label="Labels" value={data().labels.map((l: any) => l.name).join(", ")} />
                  </Show>
                  <Row
                    label="Opened"
                    value={`${ago(data().createdAt)}${data().mergedAt ? `, merged ${ago(data().mergedAt)}` : ""}, updated ${ago(data().updatedAt)}`}
                  />
                  <Row label="Link" value={data().url} fg={color.blue} />
                </Section>

                <Section id="description" title="Description">
                  <Body content={clean(data().body ?? "")} syntax={props.syntax} />
                </Section>

                <Section id="checks" title="CI checks" summary={checkSummary().text} summaryFg={checkSummary().fg}>
                  <Show when={checks().length} fallback={<text fg={color.dim}>No checks reported.</text>}>
                    <For each={checks()}>
                      {(check) => {
                        const style = checkStyle(check.state)
                        return (
                          <box flexDirection="row">
                            <text fg={style.fg}>{`${style.icon} `}</text>
                            <text fg={ctx.theme.text.base} wrapMode="word" flexShrink={1}>
                              {check.name}
                            </text>
                            <text fg={color.dim}>{`  ${check.state.toLowerCase()}`}</text>
                          </box>
                        )
                      }}
                    </For>
                  </Show>
                </Section>

                <Section
                  id="reviews"
                  title="Reviews"
                  summary={`${visibleReviews().length}${findingCount() ? `, ${findingCount()} line comments` : ""}`}
                  summaryFg={findingCount() ? color.yellow : undefined}
                >
                  <Show when={staleCount()}>
                    <text fg={color.dim}>
                      {`${staleCount()} stale Bugbot run${staleCount() === 1 ? "" : "s"} ${showStale() ? "shown" : "hidden"} (s to toggle)`}
                    </text>
                  </Show>
                  <Show when={visibleReviews().length} fallback={<text fg={color.dim}>No reviews yet.</text>}>
                    <For each={visibleReviews()}>
                      {(review) => (
                        <box flexDirection="column" marginTop={1}>
                          <box flexDirection="row">
                            <text fg={ctx.theme.text.base}>{`@${review.author} `}</text>
                            <text fg={REVIEW_STATE[review.state] ?? color.dim}>
                              {String(review.state).toLowerCase().replace("_", " ")}
                            </text>
                            <text fg={color.dim}>{`  ${ago(review.submittedAt)}${isStale(review.body) ? "  (stale)" : ""}`}</text>
                          </box>
                          <Show when={clean(review.body)}>
                            <Body content={clean(review.body)} syntax={props.syntax} />
                          </Show>
                          <For each={rootComments(review.id)}>
                            {(comment) => (
                              <box flexDirection="column" marginTop={1} paddingLeft={2}>
                                <box flexDirection="row">
                                  <text fg={color.purple} wrapMode="char" flexShrink={1}>
                                    {`${comment.path}${comment.line ? `:${comment.line}` : ""}`}
                                  </text>
                                  <Show when={comment.outdated}>
                                    <text fg={color.dim}>{"  outdated"}</text>
                                  </Show>
                                </box>
                                <Body content={clean(comment.body)} syntax={props.syntax} />
                                <For each={repliesTo().get(comment.id) ?? []}>
                                  {(reply) => (
                                    <box flexDirection="column" paddingLeft={2} marginTop={1}>
                                      <text fg={color.dim}>{`↳ @${reply.author}  ${ago(reply.createdAt)}`}</text>
                                      <Body content={clean(reply.body)} syntax={props.syntax} />
                                    </box>
                                  )}
                                </For>
                              </box>
                            )}
                          </For>
                        </box>
                      )}
                    </For>
                  </Show>
                </Section>

                <Section id="comments" title="Comments" summary={String(data().comments?.length ?? 0)}>
                  <Show when={data().comments?.length} fallback={<text fg={color.dim}>No comments.</text>}>
                    <For each={data().comments}>
                      {(comment: any) => (
                        <box flexDirection="column" marginBottom={1}>
                          <box flexDirection="row">
                            <text fg={ctx.theme.text.base}>{`@${comment.author?.login ?? "unknown"}`}</text>
                            <text fg={color.dim}>{`  ${ago(comment.createdAt)}`}</text>
                          </box>
                          <Body content={clean(comment.body ?? "")} syntax={props.syntax} />
                        </box>
                      )}
                    </For>
                  </Show>
                </Section>

                <Section id="files" title="Files" summary={String(data().changedFiles ?? 0)}>
                  <For each={data().files ?? []}>
                    {(file: any) => (
                      <box flexDirection="row">
                        <text fg={color.green}>{`+${file.additions}`.padStart(6)}</text>
                        <text fg={color.red}>{` −${file.deletions}`.padEnd(7)}</text>
                        <text fg={ctx.theme.text.base} wrapMode="char" flexShrink={1}>
                          {file.path}
                        </text>
                      </box>
                    )}
                  </For>
                </Section>
              </scrollbox>
            </>
          )
        }}
      </Show>
    </box>
  )
}

export default Plugin.define({
  id: "pr-preview",
  async setup(context) {
    let syntax: any
    try {
      const core: any = await import("@opentui/core")
      syntax = core.SyntaxStyle.fromStyles({ default: { fg: context.theme.text.base } }, context.renderer.nativeScene)
    } catch {
      syntax = undefined
    }

    const removeSlot = context.ui.slot({
      append: "session.panel",
      render: (panel: PanelInput) => (
        <Show when={panel.name === PANEL}>
          <PRPanel panel={panel} syntax={syntax} />
        </Show>
      ),
    })

    context.keymap.layer(() => ({
      mode: "global",
      commands: [
        {
          id: "pr-preview.open",
          title: "Preview pull request",
          group: "GitHub",
          palette: true,
          slash: { name: "pr", aliases: ["pr-preview"], arguments: true },
          run: (input?: string) => {
            setTarget((t) => ({ ref: input?.trim() || undefined, nonce: t.nonce + 1 }))
            if (context.ui.panel.open(PANEL) === false) {
              context.ui.toast.show({ title: "PR preview", message: "Open a session first", variant: "warning" })
            }
          },
        },
        {
          id: "pr-preview.toggle-panel",
          title: "Toggle pull request preview",
          group: "GitHub",
          palette: true,
          bind: "<leader>p",
          run: () => {
            if (context.ui.panel.current()?.name === PANEL) return void context.ui.panel.close()
            setTarget((t) => ({ ...t, nonce: t.nonce + 1 }))
            if (context.ui.panel.open(PANEL) === false) {
              context.ui.toast.show({ title: "PR preview", message: "Open a session first", variant: "warning" })
            }
          },
        },
        {
          id: "pr-preview.close-global",
          title: "Close pull request preview",
          group: "GitHub",
          palette: true,
          slash: { name: "pr-close" },
          run: () => {
            if (context.ui.panel.current()?.name === PANEL) context.ui.panel.close()
          },
        },
      ],
    }))

    return () => {
      if (typeof removeSlot === "function") removeSlot()
      void context.renderer.idle().then(() => syntax?.destroy?.())
    }
  },
})
