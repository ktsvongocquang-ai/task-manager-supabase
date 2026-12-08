import type { UserRole } from '../pages/construction/types'

export type AppRole = 'Admin' | 'Quản lý thiết kế' | 'Quản lý thi công' | 'Giám Sát' | 'Sale' | 'Marketing' | 'Khách hàng' | 'Thiết kế'

const ROUTE_ACCESS: Record<string, AppRole[]> = {
    '/dieu-hanh':    ['Admin', 'Quản lý thiết kế'],
    '/dashboard':    ['Admin', 'Quản lý thiết kế', 'Thiết kế', 'Sale', 'Marketing'],
    '/kanban':       ['Admin', 'Quản lý thiết kế', 'Thiết kế', 'Sale', 'Marketing'],
    '/tasks':        ['Admin', 'Quản lý thiết kế', 'Thiết kế', 'Sale', 'Marketing'],
    '/schedule':     ['Admin', 'Quản lý thiết kế', 'Thiết kế', 'Sale', 'Marketing'],
    '/gantt':        ['Admin', 'Quản lý thiết kế', 'Thiết kế', 'Sale', 'Marketing'],
    '/projects':     ['Admin', 'Quản lý thiết kế', 'Thiết kế', 'Sale', 'Marketing'],
    '/construction': ['Admin', 'Quản lý thiết kế', 'Quản lý thi công', 'Giám Sát', 'Khách hàng'],
    '/cong-truong':  ['Admin', 'Quản lý thiết kế', 'Quản lý thi công', 'Giám Sát'],
    '/finance':      ['Admin', 'Quản lý thiết kế'],
    '/history':      ['Admin', 'Quản lý thiết kế'],
    '/users':        ['Admin'],
    '/profile':      ['Admin', 'Quản lý thiết kế', 'Quản lý thi công', 'Giám Sát', 'Sale', 'Marketing', 'Khách hàng', 'Thiết kế'],
    '/mytasks':      ['Admin', 'Quản lý thiết kế', 'Thiết kế', 'Sale', 'Marketing'],
    '/training':     ['Admin', 'Quản lý thiết kế', 'Thiết kế', 'Sale', 'Marketing', 'Quản lý thi công', 'Giám Sát'],
    '/portfolio': ['Admin', 'Marketing'],
    '/bao-gia':      ['Admin'],
}

export const getDefaultRoute = (role?: string | null): string => {
    switch (role) {
        case 'Admin':
        case 'Quản lý thiết kế':
            return '/dieu-hanh'
        case 'Thiết kế':
            return '/mytasks'
        case 'Sale':
        case 'Marketing':
            return '/kanban'
        case 'Quản lý thi công':
        case 'Giám Sát':
            return '/cong-truong'
        case 'Khách hàng':
            return '/construction'
        default:
            return '/kanban'
    }
}

export const canAccessRoute = (role?: string | null, path?: string | null): boolean => {
    if (!role || !path) return false
    if (role === 'Admin') return true
    const matchedKey = Object.keys(ROUTE_ACCESS).find(
        route => path === route || path.startsWith(route + '/')
    )
    if (!matchedKey) return true
    return ROUTE_ACCESS[matchedKey].includes(role as AppRole)
}

/** 3 role chỉ được vào module thi công */
export const isConstructionOnlyRole = (role?: string | null): boolean =>
    role === 'Quản lý thi công' || role === 'Giám Sát' || role === 'Khách hàng'

export const isAdminRole = (role?: string | null): boolean =>
    role === 'Admin'

export const isManagerRole = (role?: string | null): boolean =>
    role === 'Admin' || role === 'Quản lý thiết kế' || role === 'Quản lý thi công'

/** Map profile.role → UserRole nội bộ của Construction module */
export const getConstructionUserRole = (role?: string | null): UserRole => {
    if (role === 'Quản lý thi công') return 'MANAGER'
    if (role === 'Giám Sát')        return 'ENGINEER'
    if (role === 'Khách hàng')      return 'HOMEOWNER'
    return 'MANAGER'
}

/**
 * GIÁM SÁT NGOÀI (thuê ngoài, không phải nhân sự DQH): vai trò "Giám Sát" + chức danh có chữ "ngoài" / "CTV" /
 * "cộng tác" / "freelance" (Admin gõ ở ô Chức danh khi tạo tài khoản). Chỉ thấy màn Công trường bản gọn:
 * Hạng mục (Ghi nhanh · Chụp lỗi · Báo cáo) · Tiến độ · Nghiệm thu. Không Trạm GS, Đào tạo, Nhắc việc, Trang chủ.
 */
export const EXTERNAL_SUPERVISOR = 'Giám sát ngoài'
export const isExternalSupervisor = (p?: { role?: string | null; position?: string | null } | null): boolean =>
    (p?.role || '').trim() === 'Giám Sát' && /ngoài|ngoai|ctv|cộng tác|cong tac|freelance/i.test(p?.position || '')
/**
 * BẢN GỌN (tạm thời, 12/2026 — 2 giám sát, 2 công trình): app chỉ còn 3 việc chính —
 * báo lỗi · tiến độ + nhật ký · báo cáo chủ nhà / thầu phụ. Đổi thành false là hiện lại đủ chức năng như cũ.
 */
export const SIMPLE_MODE = true
/** Giám sát dùng bản gọn: mọi giám sát khi SIMPLE_MODE, hoặc giám sát ngoài. */
export const isLeanSupervisor = (p?: { role?: string | null; position?: string | null } | null): boolean =>
    isExternalSupervisor(p) || (SIMPLE_MODE && (p?.role || '').trim() === 'Giám Sát')
/** Vai trò dùng cho thanh điều hướng: giám sát bản gọn có bộ nút riêng. */
export const navRole = (p?: { role?: string | null; position?: string | null } | null): string =>
    isLeanSupervisor(p) ? EXTERNAL_SUPERVISOR : (p?.role || '').trim()
/** Trang giám sát ngoài được vào. */
export const externalCanAccess = (path: string) => path.startsWith('/cong-truong') || path.startsWith('/profile')
