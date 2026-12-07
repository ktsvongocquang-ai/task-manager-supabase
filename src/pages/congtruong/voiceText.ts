/** Ghép câu vừa nói vào chữ đã có (thêm dấu phẩy, viết hoa chữ đầu nếu ô đang trống). */
export const appendSpoken = (cur: string, spoken: string) => {
    const s = spoken.trim()
    if (!s) return cur
    if (!cur.trim()) return s.charAt(0).toUpperCase() + s.slice(1)
    return cur.replace(/\s*$/, '') + (/[.!?,;:]$/.test(cur.trim()) ? ' ' : ', ') + s
}
