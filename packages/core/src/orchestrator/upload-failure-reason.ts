import { UpupError, UpupErrorCode } from '../errors'
import { UpupUploadBatchError } from '../upload-manager'

/** How many different reasons one message names before it stops. */
const MAX_REASONS = 3
/** The footer is one line in a panel of fixed height. */
const MAX_REASON_LENGTH = 200
/** tus-js-client appends the request URL and the whole response body. */
const REQUEST_DETAILS = /, (?:caused by|originated from request \()[\s\S]*$/
/** Class defaults: the answer itself carried no code. */
const GENERIC_CODES = new Set<string>([
    UpupErrorCode.STORAGE_ERROR,
    UpupErrorCode.NETWORK_ERROR,
])

/**
 * What the person reads after a failed run. The run-level error of a batch only
 * counts its failures ("2 file upload(s) failed"), so the reasons are taken
 * from the files themselves:
 *
 * - every file failed for the same reason: that reason, with its code;
 * - otherwise: the count, followed by the different reasons.
 */
export function describeUploadFailure(
    error: Error,
    fileCount: number,
): { message: string; code: string | undefined } {
    if (!(error instanceof UpupUploadBatchError)) {
        return { message: reasonOf(error), code: codeOf(error) }
    }
    const causes = error.errors.map(failure => failure.error)
    const reasons = [...new Set(causes.map(reasonOf).filter(Boolean))]
    if (reasons.length === 0) return { message: error.message, code: undefined }

    const codes = new Set(causes.map(codeOf))
    const code = codes.size === 1 ? [...codes][0] : undefined
    const [onlyReason] = reasons
    // The rows do not mark a failed file, so a partial failure keeps the count.
    const allFailed = causes.length === fileCount
    if (reasons.length === 1 && onlyReason !== undefined && allFailed) {
        return { message: onlyReason, code }
    }
    const named = reasons.slice(0, MAX_REASONS).join('; ')
    const more = reasons.length > MAX_REASONS ? '; ...' : ''
    return { message: `${error.message}: ${named}${more}`, code }
}

function reasonOf(error: Error): string {
    const text = error.message.replace(REQUEST_DETAILS, '').trim()
    return text.length > MAX_REASON_LENGTH
        ? `${text.slice(0, MAX_REASON_LENGTH)}...`
        : text
}

function codeOf(error: Error): string | undefined {
    if (!(error instanceof UpupError) || GENERIC_CODES.has(error.code)) {
        return undefined
    }
    return error.code
}
