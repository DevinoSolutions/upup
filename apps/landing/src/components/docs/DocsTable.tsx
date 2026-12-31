import {
    Children,
    cloneElement,
    isValidElement,
    type ComponentProps,
    type ReactElement,
    type ReactNode,
} from 'react'

type Part = ReactElement<{
    children?: ReactNode
    className?: string
    role?: string
    'data-label'?: string
}>

const parts = (node: ReactNode): Part[] =>
    Children.toArray(node).filter((child): child is Part =>
        isValidElement(child),
    )

const text = (node: ReactNode): string =>
    Children.toArray(node)
        .map(child =>
            isValidElement<{ children?: ReactNode }>(child)
                ? text(child.props.children)
                : String(child),
        )
        .join('')

/** Three to five columns: blocks on a phone, a table from there up. */
const NARROW = {
    table: 'max-sm:block',
    head: 'max-sm:sr-only',
    body: 'max-sm:block',
    row: 'max-sm:block max-sm:pb-3',
    headingCell:
        'max-sm:block max-sm:px-0 max-sm:pt-3 max-sm:pb-1 max-sm:font-semibold',
    answerCell:
        'max-sm:block max-sm:px-0 max-sm:py-1 max-sm:before:block max-sm:before:text-xs max-sm:before:font-medium max-sm:before:text-gray-500 max-sm:before:content-[attr(data-label)] dark:max-sm:before:text-gray-400',
}

/** Six columns or more: the text column has room for them from a 1280px screen up, in small type. */
const WIDE = {
    table: 'max-xl:block xl:text-[13px]',
    head: 'max-xl:sr-only',
    body: 'max-xl:block',
    row: 'max-xl:block max-xl:pb-3',
    headingCell:
        'max-xl:block max-xl:px-0 max-xl:pt-3 max-xl:pb-1 max-xl:font-semibold xl:px-1',
    answerCell:
        'max-xl:block max-xl:px-0 max-xl:py-1 max-xl:before:block max-xl:before:text-xs max-xl:before:font-medium max-xl:before:text-gray-500 max-xl:before:content-[attr(data-label)] dark:max-xl:before:text-gray-400 xl:px-1',
}

/**
 * A markdown table in the docs. With three columns or more a phone shows each row as a block, every
 * answer under its column's name: the comparison pages kept 655px on a 360px screen, so the upup
 * column was off the screen (2026-12-26). The names are read from the table's own header row, and
 * the roles are written out because a table part that is no longer displayed as one loses its own.
 * From six columns on the same blocks are used up to 1280px: next to the docs menus the text column
 * is 456px on a 1024px screen, and an eight-column table needs 600.
 * Two columns stay a table; one that is still too wide scrolls in its own box, never the page.
 */
export function DocsTable({ children, ...props }: ComponentProps<'table'>) {
    const [head, body] = parts(children)
    const headRow = head ? parts(head.props.children)[0] : undefined
    const names = headRow
        ? parts(headRow.props.children).map(cell => text(cell.props.children))
        : []

    if (!head || !headRow || !body || names.length < 3) {
        return (
            <div className="my-4 overflow-x-auto">
                <table {...props}>{children}</table>
            </div>
        )
    }

    const look = names.length < 6 ? NARROW : WIDE

    return (
        <div className="my-4 overflow-x-auto">
            <table {...props} role="table" className={look.table}>
                {cloneElement(
                    head,
                    { role: 'rowgroup', className: look.head },
                    cloneElement(
                        headRow,
                        { role: 'row' },
                        parts(headRow.props.children).map(cell =>
                            cloneElement(cell, {
                                role: 'columnheader',
                                ...(look === WIDE && { className: 'xl:px-1' }),
                            }),
                        ),
                    ),
                )}
                {cloneElement(
                    body,
                    { role: 'rowgroup', className: look.body },
                    parts(body.props.children).map(row =>
                        cloneElement(
                            row,
                            {
                                role: 'row',
                                className: look.row,
                            },
                            parts(row.props.children).map((cell, index) =>
                                cloneElement(cell, {
                                    role: 'cell',
                                    ...(index > 0 && {
                                        'data-label': names[index],
                                    }),
                                    className:
                                        index > 0
                                            ? look.answerCell
                                            : look.headingCell,
                                }),
                            ),
                        ),
                    ),
                )}
            </table>
        </div>
    )
}
