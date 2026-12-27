import type { FilesProgressMap } from '../file-utils'
import type { UploadFile } from '../types/upload-file'
import { UploadStatus } from '../types/upload-status'

/**
 * How far the files that are on the list now have got. Progress entries of
 * removed files stay in the map, so summing the map would count them too.
 */
export function overallProgress(
    files: ReadonlyMap<string, UploadFile>,
    progress: FilesProgressMap,
): { uploadedBytes: number; totalProgress: number } {
    let uploadedBytes = 0
    let totalBytes = 0
    let stored = 0
    for (const [id, file] of files) {
        totalBytes += file.size
        const sent = progress[id]
        if (file.key != null || file.status === UploadStatus.SUCCESSFUL) {
            stored++
            uploadedBytes += file.size
        } else if (sent && sent.total > 0) {
            // A custom strategy may report another unit than bytes.
            uploadedBytes += Math.round(
                file.size * Math.min(1, sent.loaded / sent.total),
            )
        }
    }
    if (files.size === 0) return { uploadedBytes: 0, totalProgress: 0 }
    if (stored === files.size) return { uploadedBytes, totalProgress: 100 }
    // The bytes are out before the storage has confirmed the last file: 100%
    // is only shown once every file is stored.
    const totalProgress =
        totalBytes > 0
            ? Math.min(99, Math.floor((uploadedBytes / totalBytes) * 100))
            : 0
    return { uploadedBytes, totalProgress }
}
