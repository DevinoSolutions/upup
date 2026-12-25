import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

// Runs the real "Collect the build arguments" script of the `build` job, so a
// production image can no longer be published without its Analytics id (every
// one was from 2026-08-01 on, and nothing said so).

const WORKFLOW = readFileSync(
    fileURLToPath(
        new URL('../../.github/workflows/dokploy.yml', import.meta.url),
    ),
    'utf8',
).replaceAll('\r\n', '\n')

const buildJob = WORKFLOW.split(/^ {4}check:$/m)[0]
const step = buildJob.split('- name: Collect the build arguments')[1]
const script = step
    .split('run: |\n')[1]
    .split(/^ {12}- /m)[0]
    .replace(/^ {18}/gm, '')

const BASE = 'NEXT_PUBLIC_BASE_URL'
const GA = 'NEXT_PUBLIC_GOOGLE_ANALYTICS_ID'

function collect({ branch, names = `${BASE} ${GA}`, vars }) {
    const dir = mkdtempSync(join(tmpdir(), 'build-args-'))
    const output = join(dir, 'output')
    try {
        const run = spawnSync('bash', ['-c', script], {
            encoding: 'utf8',
            env: {
                PATH: process.env.PATH,
                GITHUB_OUTPUT: output,
                GITHUB_SHA: 'a'.repeat(40),
                REF: `refs/heads/${branch}`,
                NAMES: names,
                ...vars,
            },
        })
        return {
            status: run.status,
            log: run.stdout + run.stderr,
            output: run.status === 0 ? readFileSync(output, 'utf8') : '',
        }
    } finally {
        rmSync(dir, { recursive: true, force: true })
    }
}

test('a production build without the Google Analytics id fails and names the variable', () => {
    for (const vars of [
        { PROD_NEXT_PUBLIC_BASE_URL: 'https://site.test' },
        {
            PROD_NEXT_PUBLIC_BASE_URL: 'https://site.test',
            PROD_NEXT_PUBLIC_GOOGLE_ANALYTICS_ID: '',
        },
    ]) {
        const run = collect({ branch: 'master', vars })
        assert.equal(run.status, 1)
        assert.match(run.log, /::error::.*PROD_NEXT_PUBLIC_GOOGLE_ANALYTICS_ID/)
    }
})

test('a production build passes the Google Analytics id to the image', () => {
    const run = collect({
        branch: 'master',
        vars: {
            PROD_NEXT_PUBLIC_BASE_URL: 'https://site.test',
            PROD_NEXT_PUBLIC_GOOGLE_ANALYTICS_ID: 'G-TEST123',
        },
    })
    assert.equal(run.status, 0, run.log)
    assert.match(run.output, /^NEXT_PUBLIC_GOOGLE_ANALYTICS_ID=G-TEST123$/m)
})

test('a dev build needs no Google Analytics id', () => {
    const run = collect({
        branch: 'dev',
        vars: { DEV_NEXT_PUBLIC_BASE_URL: 'https://dev.site.test' },
    })
    assert.equal(run.status, 0, run.log)
    assert.match(run.output, /^NEXT_PUBLIC_GOOGLE_ANALYTICS_ID=$/m)
})

test('a production image that does not take the id is not held to it', () => {
    const run = collect({
        branch: 'master',
        names: BASE,
        vars: { PROD_NEXT_PUBLIC_BASE_URL: 'https://site.test' },
    })
    assert.equal(run.status, 0, run.log)
})

test('the base URL stays required on every branch', () => {
    for (const branch of ['master', 'dev']) {
        const run = collect({ branch, vars: {} })
        assert.equal(run.status, 1)
        assert.match(run.log, /NEXT_PUBLIC_BASE_URL is not defined/)
    }
})
