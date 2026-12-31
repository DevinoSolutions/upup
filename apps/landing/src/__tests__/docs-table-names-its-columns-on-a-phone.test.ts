import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'

import { DocsTable } from '@/components/docs/DocsTable'

/** The tree MDX hands over for a markdown table: line breaks between the parts, code inside a cell. */
function render(headers: string[], rows: string[][]) {
    return renderToStaticMarkup(
        h(
            DocsTable,
            null,
            '\n',
            h(
                'thead',
                null,
                h('tr', null, ...headers.map(name => h('th', null, name))),
            ),
            '\n',
            h(
                'tbody',
                null,
                ...rows.map(cells =>
                    h(
                        'tr',
                        null,
                        ...cells.map(cell =>
                            h('td', null, h('code', null, cell)),
                        ),
                    ),
                ),
            ),
        ),
    )
}

describe('a markdown table in the docs', () => {
    it('carries its column name on every answer when it has three columns', () => {
        const html = render(
            ['Feature', 'Uppy', 'upup'],
            [
                ['License', 'MIT', 'MIT'],
                ['i18n', 'Yes', 'ICU'],
            ],
        )

        expect(html.split('data-label="Uppy"')).toHaveLength(3)
        expect(html.split('data-label="upup"')).toHaveLength(3)
        expect(html).not.toContain('data-label="Feature"')
        expect(html.split('role="columnheader"')).toHaveLength(4)
        expect(html).toContain('<code>ICU</code>')
    })

    it('keeps the blocks up to 1280px when it has six columns, and not when it has five', () => {
        const six = render(
            ['Library', 'Uppy', 'FilePond', 'Dropzone', 'tus', 'upup'],
            [['React', 'Yes', 'Yes', 'Yes', 'No', 'Yes']],
        )
        const five = render(
            ['Library', 'Uppy', 'FilePond', 'Dropzone', 'upup'],
            [['React', 'Yes', 'Yes', 'Yes', 'Yes']],
        )

        expect(six).toContain(
            '<table role="table" class="max-xl:block xl:text-[13px]">',
        )
        expect(six).toContain('max-xl:before:content-[attr(data-label)]')
        expect(six).not.toContain('max-sm:')
        expect(five).toContain('<table role="table" class="max-sm:block">')
        expect(five).not.toContain('xl:')
    })

    it('stays an ordinary table when it has two columns', () => {
        const html = render(['Code', 'Meaning'], [['E1', 'Too large']])

        expect(html).not.toContain('data-label')
        expect(html).not.toContain('role=')
        expect(html).toContain('<td><code>Too large</code></td>')
    })
})
