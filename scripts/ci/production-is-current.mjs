#!/usr/bin/env node
// Says when production has not followed `master` for too long, and why
// (watch-production-is-current.yml). Born 2026-12-23, after another product that
// deploys the same way stood still for a day: the build was green, the release was
// published, and the deploy platform was holding it. Nothing said so.
//
// The site does not say which commit it serves, so this reads the release records
// on GitHub (Deployments with task `dokploy:<key>`) and what the platform answered
// on them. An accepted release is answered within seconds, so the answer, or its
// absence, tells the cases apart:
//   blocked  no answer at all: the platform is holding the release
//   waiting  accepted, but not finished
//   failed   the platform reported an error, or no release was published
// What it cannot see: a rollback made on the platform itself.
//
// Usage: node scripts/ci/production-is-current.mjs   (env: see main() below)
import { appendFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

const HOUR = 3_600_000
const short = sha => sha.slice(0, 7)

/**
 * @param {object} facts
 * @param {string} facts.head    the newest commit on master
 * @param {string} facts.headAt  when that commit landed (ISO)
 * @param {{sha: string, createdAt: string, answers: {state: string, text: string}[]}[]} facts.releases
 *        newest first; `answers` newest first
 * @param {number} facts.now     ms since epoch
 * @param {number} facts.graceHours
 * @returns {{state: 'current'|'recent'|'behind', live: string|null, kind?: string, why?: string, sinceHours?: number, release?: string}}
 */
export function judge({ head, headAt, releases, now, graceHours }) {
    const at = releases.findIndex(r => r.answers[0]?.state === 'success')
    const live = at === -1 ? null : releases[at].sha
    if (live === head) return { state: 'current', live }

    // How long users have been waiting: since the oldest release that came after
    // the one being served, so a new merge never restarts the clock.
    const newer = at === -1 ? releases : releases.slice(0, at)
    const since = newer.length > 0 ? newer[newer.length - 1].createdAt : headAt
    const sinceHours = (now - Date.parse(since)) / HOUR
    if (sinceHours < graceHours) return { state: 'recent', live, sinceHours }

    const newest = newer[0]
    const behind = {
        state: 'behind',
        live,
        sinceHours,
        release: newest?.sha ?? head,
    }
    if (!newest) {
        return {
            ...behind,
            kind: 'failed',
            why: 'no release was published for master: look at the "Dokploy" workflow run of this commit',
        }
    }
    const answer = newest.answers[0]
    if (!answer) {
        return {
            ...behind,
            kind: 'blocked',
            why: `the deploy platform never answered release ${short(newest.sha)}: it is holding it. The reason is on the service's General tab there. An old block stays until somebody with admin rights presses "Check now" there; a newer release does not lift it`,
        }
    }
    if (['queued', 'pending', 'in_progress'].includes(answer.state)) {
        return {
            ...behind,
            kind: 'waiting',
            why: `release ${short(newest.sha)} was accepted but never finished ("${answer.text}")`,
        }
    }
    return {
        ...behind,
        kind: 'failed',
        why: `release ${short(newest.sha)} ended as "${answer.state}": ${answer.text || 'no reason given'}`,
    }
}

/** What the tracking issue says; the first line alone decides whether it is news. */
export function report(verdict) {
    const serves = verdict.live
        ? `production serves ${short(verdict.live)}`
        : 'no earlier release is known to be live'
    return [
        `**${verdict.kind}**: release ${short(verdict.release)} is not live, ${serves}.`,
        '',
        `Why: ${verdict.why}.`,
        `Waiting for ${Math.floor(verdict.sinceHours)} hours.`,
    ].join('\n')
}

async function getJson(url, headers) {
    for (let attempt = 1; ; attempt++) {
        try {
            const res = await fetch(url, {
                headers,
                signal: AbortSignal.timeout(30_000),
            })
            if (!res.ok) throw new Error(`${url} answered ${res.status}`)
            return await res.json()
        } catch (error) {
            if (attempt === 3) throw error
            await new Promise(done => setTimeout(done, attempt * 5_000))
        }
    }
}

async function main() {
    const { TASK, GITHUB_REPOSITORY, GITHUB_TOKEN, GRACE_HOURS } = process.env
    const api = path =>
        getJson(`https://api.github.com/repos/${GITHUB_REPOSITORY}${path}`, {
            authorization: `Bearer ${GITHUB_TOKEN}`,
            accept: 'application/vnd.github+json',
        })
    const head = await api('/commits/master')
    const deployments = await api(
        `/deployments?task=${encodeURIComponent(TASK)}&per_page=30`,
    )
    const releases = await Promise.all(
        deployments.map(async d => ({
            sha: d.sha,
            createdAt: d.created_at,
            answers: (
                await api(`/deployments/${d.id}/statuses?per_page=10`)
            ).map(s => ({ state: s.state, text: s.description ?? '' })),
        })),
    )
    const verdict = judge({
        head: head.sha,
        headAt: head.commit.committer.date,
        releases,
        now: Date.now(),
        graceHours: Number(GRACE_HOURS),
    })
    const text = verdict.state === 'behind' ? report(verdict) : ''
    console.log(verdict.state, text)
    if (process.env.GITHUB_OUTPUT) {
        appendFileSync(
            process.env.GITHUB_OUTPUT,
            `state=${verdict.state}\nreport<<EOF_REPORT\n${text}\nEOF_REPORT\n`,
        )
    }
}

if (
    process.argv[1] &&
    import.meta.url === pathToFileURL(process.argv[1]).href
) {
    await main()
}
