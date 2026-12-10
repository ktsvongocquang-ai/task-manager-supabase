/**
 * Link ảnh thu nhỏ cho danh sách.
 *  - Ảnh trên máy chủ riêng (api.dqhsever.cloud): thu nhỏ ngay tại máy chủ đó (Supabase render/image) — không tốn hạn mức ảnh của Vercel.
 *  - Ảnh cũ còn ở *.supabase.co: qua bộ tối ưu ảnh của Vercel (vercel.json).
 *  - Ảnh blob:/máy cục bộ: giữ nguyên.
 */
const OWN = 'https://api.dqhsever.cloud/storage/v1/object/public/'
const CLOUD = /^https:\/\/[^/]+\.supabase\.co\//
export const thumbUrl = (u: string, w = 300, q = 60): string => {
    if (!u || import.meta.env.DEV) return u
    if (u.startsWith(OWN)) return `https://api.dqhsever.cloud/storage/v1/render/image/public/${u.slice(OWN.length).split('?')[0]}?width=${w}&quality=${q}&resize=contain`
    return CLOUD.test(u) ? `/_vercel/image?url=${encodeURIComponent(u)}&w=${w}&q=${q}` : u
}
