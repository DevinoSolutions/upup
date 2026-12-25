import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render } from '@testing-library/react'
import React from 'react'
import type { Translations } from '@useupup/core'
import FilePreviewThumbnail from '../src/components/FilePreviewThumbnail'

vi.mock('../src/context/UploaderContext', () => ({
    useUploaderTheme: () => ({ isDark: false }),
}))

afterEach(() => cleanup())

const labels = { loading: 'Loading' } as unknown as Translations

function thumbnail(fileType: string, fileName: string) {
    return render(
        <FilePreviewThumbnail
            canPreview={false}
            setCanPreview={() => {}}
            fileType={fileType}
            fileName={fileName}
            fileUrl="blob:https://host.example/1234"
            slotClasses={{} as never}
            allowPreview={false}
            labels={labels}
        />,
    )
}

describe('FilePreviewThumbnail: only media goes into <object>', () => {
    it.each([
        ['application/xhtml+xml', 'page.xhtml'],
        ['application/xml', 'data.xml'],
        ['application/octet-stream', 'blob.bin'],
        ['', 'no-type'],
    ])('shows an icon and no <object> for %s', (type, name) => {
        const { container } = thumbnail(type, name)

        expect(container.querySelector('object')).toBeNull()
        expect(
            container.querySelector('[data-testid="upup-file-icon"]'),
        ).not.toBeNull()
    })

    it.each([
        ['audio/mpeg', 'song.mp3'],
        ['video/mp4', 'clip.mp4'],
    ])('still probes %s with an <object>', (type, name) => {
        const { container } = thumbnail(type, name)

        expect(container.querySelector('object')).not.toBeNull()
    })
})
