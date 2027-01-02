import assert from 'node:assert/strict'
import { test } from 'node:test'
import { judge, report } from './production-is-current.mjs'

const NOW = Date.parse('2026-12-23T12:00:00Z')
const hoursAgo = h => new Date(NOW - h * 3_600_000).toISOString()
const OLD = 'a'.repeat(40)
const MID = 'b'.repeat(40)
const NEW = 'c'.repeat(40)
const DONE = { state: 'success', text: 'Deployed by Dokploy' }
const ACCEPTED = {
    state: 'in_progress',
    text: 'Dokploy accepted the deployment',
}
const release = (sha, hours, ...answers) => ({
    sha,
    createdAt: hoursAgo(hours),
    answers,
})
const verdictOf = (releases, extra = {}) =>
    judge({
        head: NEW,
        headAt: hoursAgo(5),
        releases,
        now: NOW,
        graceHours: 2,
        ...extra,
    })

test('production is current when the newest commit was deployed, however long ago', () => {
    const verdict = verdictOf([
        release(NEW, 300, DONE, ACCEPTED),
        release(OLD, 400, DONE),
    ])
    assert.equal(verdict.state, 'current')
})

test('a release younger than two hours raises no alarm', () => {
    const verdict = verdictOf([release(NEW, 1), release(OLD, 90, DONE)])
    assert.equal(verdict.state, 'recent')
})

test('a release the platform never answered is blocked, and the report says who can lift it', () => {
    const verdict = verdictOf([release(NEW, 5), release(OLD, 90, DONE)])
    assert.equal(verdict.kind, 'blocked')
    assert.match(
        report(verdict),
        /^\*\*blocked\*\*: release ccccccc is not live, production serves aaaaaaa\./,
    )
    assert.match(report(verdict), /presses "Check now"/)
})

test('a new merge does not restart the clock of an older release that is still waiting', () => {
    const verdict = verdictOf([
        release(NEW, 0.5),
        release(MID, 26),
        release(OLD, 90, DONE),
    ])
    assert.equal(verdict.state, 'behind')
    assert.equal(Math.floor(verdict.sinceHours), 26)
    assert.equal(verdict.release, NEW)
})

test('an accepted release that never finished is waiting', () => {
    const verdict = verdictOf([
        release(NEW, 3, ACCEPTED),
        release(OLD, 90, DONE),
    ])
    assert.equal(verdict.kind, 'waiting')
})

test('a release the platform could not deploy is failed, with its own words', () => {
    const verdict = verdictOf([
        release(
            NEW,
            3,
            { state: 'failure', text: 'image not found' },
            ACCEPTED,
        ),
        release(OLD, 90, DONE),
    ])
    assert.equal(verdict.kind, 'failed')
    assert.match(verdict.why, /ended as "failure": image not found/)
})

test('a commit that never got a release points at the build', () => {
    const verdict = verdictOf([release(OLD, 90, DONE)])
    assert.equal(verdict.kind, 'failed')
    assert.equal(verdict.release, NEW)
    assert.match(verdict.why, /no release was published for master/)
})

test('with no deployed release on record it never claims to know what is live', () => {
    const verdict = verdictOf([release(NEW, 5)])
    assert.equal(verdict.live, null)
    assert.match(report(verdict), /no earlier release is known to be live/)
})
