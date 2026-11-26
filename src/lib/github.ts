import { GITHUB_TOKEN } from 'astro:env/server'

// GitHub activity: 53 weeks x 7 days (Sunday first), -1 = future day.
export type Weeks = number[][]
export type Activity = { weeks: Weeks; streak: number; language: string | null }

type Day = { contributionCount: number; weekday: number }
type Week = { contributionDays: Day[] }
type Repo = { languages: { edges: { size: number; node: { name: string } }[] } }
type PushEvent = { type: string; created_at: string; payload?: { size?: number } }

const USER = 'anjerodev'
const WEEKS = 53
const DAY = 24 * 60 * 60 * 1000

const empty = (): Weeks =>
  Array.from({ length: WEEKS }, () => Array<number>(7).fill(0))

// Full year (private contributions included, as anonymous counts) plus language mix. Needs a token.
async function fromGraphql(token: string): Promise<Partial<Activity> | null> {
  const since = new Date(Date.now() - 365 * DAY).toISOString()
  const query = `{ user(login: "${USER}") {
    contributionsCollection { contributionCalendar { weeks { contributionDays { contributionCount weekday } } } }
    repositories(first: 100, ownerAffiliations: OWNER, isFork: false, orderBy: {field: PUSHED_AT, direction: DESC}) {
      nodes { pushedAt languages(first: 5, orderBy: {field: SIZE, direction: DESC}) { edges { size node { name } } } }
    }
  } }`
  const res = await fetch('https://api.github.com/graphql', {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ query }),
  })
  if (!res.ok) return null
  const user = (await res.json())?.data?.user
  const weeks = user?.contributionsCollection?.contributionCalendar?.weeks
  if (!Array.isArray(weeks)) return null

  const out = empty().map((w) => w.map(() => -1))
  const offset = Math.max(WEEKS - weeks.length, 0)
  ;(weeks as Week[]).slice(-WEEKS).forEach((week, i) => {
    for (const day of week.contributionDays) {
      out[offset + i][day.weekday] = day.contributionCount
    }
  })

  const sizes = new Map<string, number>()
  for (const repo of (user.repositories?.nodes ?? []) as (Repo & { pushedAt: string })[]) {
    if (repo.pushedAt < since) continue
    for (const { size, node } of repo.languages.edges) {
      sizes.set(node.name, (sizes.get(node.name) ?? 0) + size)
    }
  }
  const language = [...sizes].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null
  return { weeks: out, language }
}

// No token: recent public pushes only (GitHub keeps ~90 days).
async function fromEvents(): Promise<Partial<Activity> | null> {
  const perDay = new Map<string, number>()
  for (let page = 1; page <= 3; page++) {
    const res = await fetch(
      `https://api.github.com/users/${USER}/events/public?per_page=100&page=${page}`,
      { headers: { Accept: 'application/vnd.github+json' } },
    )
    if (!res.ok) return null
    const events: PushEvent[] = await res.json()
    for (const e of events) {
      if (e.type !== 'PushEvent') continue
      const day = String(e.created_at).slice(0, 10)
      perDay.set(day, (perDay.get(day) ?? 0) + (e.payload?.size ?? 1))
    }
    if (events.length < 100) break
  }

  const today = new Date()
  today.setUTCHours(0, 0, 0, 0)
  const start = new Date(today)
  start.setUTCDate(start.getUTCDate() - today.getUTCDay() - (WEEKS - 1) * 7)

  const out = empty()
  for (let w = 0; w < WEEKS; w++) {
    for (let d = 0; d < 7; d++) {
      const date = new Date(start)
      date.setUTCDate(start.getUTCDate() + w * 7 + d)
      out[w][d] =
        date > today ? -1 : (perDay.get(date.toISOString().slice(0, 10)) ?? 0)
    }
  }
  return { weeks: out }
}

let cache: { data: Activity; at: number } | null = null

// Consecutive days with activity up to today (an empty today doesn't break it yet).
function currentStreak(weeks: Weeks): number {
  const days = weeks.flat().filter((n) => n >= 0)
  let end = days.length - 1
  if (days[end] === 0) end--
  let streak = 0
  for (let i = end; i >= 0 && days[i] > 0; i--) streak++
  return streak
}

// Refreshed at most once a day per server process; a failed refresh keeps the last good data.
export async function getActivity(): Promise<Activity> {
  if (cache && Date.now() - cache.at < DAY) return cache.data
  try {
    const part = (GITHUB_TOKEN && (await fromGraphql(GITHUB_TOKEN))) || (await fromEvents())
    if (part?.weeks) {
      cache = {
        data: {
          weeks: part.weeks,
          streak: currentStreak(part.weeks),
          language: part.language ?? null,
        },
        at: Date.now(),
      }
    }
  } catch {
    // fall through to stale or empty data
  }
  return cache?.data ?? { weeks: empty(), streak: 0, language: null }
}
