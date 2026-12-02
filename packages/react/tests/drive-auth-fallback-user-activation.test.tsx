import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, fireEvent, cleanup } from '@testing-library/react'

// DriveAuthFallback auto-starts the sign-in popup once on mount. That only
// works while the page still has transient user activation (the tile click
// that mounted it); a view that mounts after a network wait has none left, so
// the popup would be blocked. The auto-start must skip then and leave the
// Sign-in button as the in-click path.
vi.mock('../src/context/UploaderContext', () => ({
    useUploaderTheme: () => ({ isDark: false, slotOverrides: {} }),
    useUploaderI18n: () => ({
        translations: {
            driveLoadError: "Couldn't load files: {{message}}",
            authenticatePrompt: 'Sign in to {{provider}}',
            signInWith: 'Sign in with {{provider}}',
            popupBlocked: 'Popup blocked',
        },
    }),
}))

import DriveAuthFallback from '../src/components/shared/DriveAuthFallback'

function setActivation(isActive: boolean | undefined) {
    if (isActive === undefined) {
        Reflect.deleteProperty(navigator, 'userActivation')
        return
    }
    Object.defineProperty(navigator, 'userActivation', {
        value: { isActive, hasBeenActive: true },
        configurable: true,
    })
}

afterEach(() => {
    cleanup()
    setActivation(undefined)
})

describe('DriveAuthFallback auto sign-in vs user activation', () => {
    it('does not auto-call onRetry when the page has no transient activation', () => {
        setActivation(false)
        const onRetry = vi.fn()
        const { getByRole } = render(
            <DriveAuthFallback providerName="Google Drive" onRetry={onRetry} />,
        )
        expect(onRetry).not.toHaveBeenCalled()

        // The button is still the manual, in-click path.
        fireEvent.click(getByRole('button'))
        expect(onRetry).toHaveBeenCalledTimes(1)
    })

    it('auto-calls onRetry exactly once when the page has transient activation', () => {
        setActivation(true)
        const onRetry = vi.fn()
        const { rerender } = render(
            <DriveAuthFallback providerName="Google Drive" onRetry={onRetry} />,
        )
        expect(onRetry).toHaveBeenCalledTimes(1)
        rerender(
            <DriveAuthFallback providerName="Google Drive" onRetry={onRetry} />,
        )
        expect(onRetry).toHaveBeenCalledTimes(1)
    })

    it('still auto-calls onRetry where the Activation API is absent', () => {
        setActivation(undefined)
        const onRetry = vi.fn()
        render(
            <DriveAuthFallback providerName="Google Drive" onRetry={onRetry} />,
        )
        expect(onRetry).toHaveBeenCalledTimes(1)
    })

    it('never auto-calls onRetry while an error is present', () => {
        setActivation(true)
        const onRetry = vi.fn()
        render(
            <DriveAuthFallback
                providerName="Google Drive"
                onRetry={onRetry}
                error={{ message: 'Popup blocked', messageKey: 'popupBlocked' }}
            />,
        )
        expect(onRetry).not.toHaveBeenCalled()
    })
})
