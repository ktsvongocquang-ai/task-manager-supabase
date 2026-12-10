import { Suspense, lazy, type ComponentType, type ReactNode } from 'react'

/**
 * Nạp chậm 1 component: chỉ tải mã khi nó thật sự được hiển thị (mở app nhanh hơn).
 * Tự bọc Suspense nên dùng thay thẳng cho component gốc. Bản mới vừa deploy làm mất file cũ → tải lại trang 1 lần.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function lazyComp<P = any>(load: () => Promise<ComponentType<P>>, fallback: ReactNode = null) {
    const C = lazy(async () => {
        try { return { default: await load() } }
        catch (e) {
            const k = 'dqh.lazy.reload'
            if (!sessionStorage.getItem(k)) { sessionStorage.setItem(k, '1'); window.location.reload() }
            throw e
        }
    })
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const Wrapped = (p: any) => <Suspense fallback={fallback}><C {...p} /></Suspense>
    return Wrapped as unknown as ComponentType<P>
}
