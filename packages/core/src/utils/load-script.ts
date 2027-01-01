import { UpupNetworkError } from '../errors'

const loading = new Map<string, Promise<void>>()

/** Loads a vendor script once per page; a failed load can be tried again. */
export function loadScriptOnce(src: string): Promise<void> {
    const known = loading.get(src)
    if (known) return known
    const started = new Promise<void>((resolve, reject) => {
        const script = document.createElement('script')
        script.src = src
        script.async = true
        script.onload = () => {
            resolve()
        }
        script.onerror = () => {
            loading.delete(src)
            script.remove()
            reject(new UpupNetworkError(`Failed to load script: ${src}`))
        }
        document.head.appendChild(script)
    })
    loading.set(src, started)
    return started
}
