export interface Shot {
    id: string; blob: Blob; url: string; text: string
    /** người dùng gạt "Lỗi" ở màn xem lại (chế độ chụp chung) */ isIssue?: boolean
    /** Gán ngay ở màn xem lại: lỗi này của đội nào, thuộc hạng mục nào. taskId rỗng + taskName có chữ = hạng mục gõ tay, chưa có trong danh sách. */
    team?: string; taskId?: string; taskName?: string
    /** Chụp lỗi: số thứ tự lỗi của ảnh này (mỗi ảnh 1 lỗi, trừ ảnh được bấm "gộp vào lỗi trên") */ group?: number
    /** Vị trí gán ở màn xem lại: tầng + khu vực */ floor?: string; area?: string
}
export interface TaskOpt { id: string; name: string; subcontractor?: string | null }

/** Mở được camera ngay trong app không (cần HTTPS + trình duyệt hỗ trợ). */
export const canUseInAppCamera = () => typeof navigator !== 'undefined' && !!navigator.mediaDevices?.getUserMedia && typeof window !== 'undefined' && window.isSecureContext

/**
 * Chia ảnh thành lỗi: ảnh có chữ = 1 lỗi; ảnh không chữ đi kèm lỗi ngay TRƯỚC nó,
 * riêng ảnh không chữ đứng ĐẦU (thói quen chụp toàn cảnh trước) đi kèm lỗi ngay SAU nó.
 * Trả về số thứ tự lỗi (0..) cho từng ảnh.
 */
export function groupIndex(texts: string[]): number[] {
    const has = texts.map(t => !!(t || '').trim())
    const first = has.indexOf(true)
    if (first < 0) return texts.map(() => 0)
    let g = 0
    return texts.map((_, i) => {
        if (i <= first) return 0
        if (has[i]) g++
        return g
    })
}
