/** Link ảnh thu nhỏ qua bộ tối ưu ảnh của Vercel (đã cấu hình cho *.supabase.co, cỡ 300/600…). Ảnh blob:/máy cục bộ giữ nguyên. */
export const thumbUrl = (u: string, w = 300, q = 60): string =>
    !u || !/^https:\/\/[^/]+\.supabase\.co\//.test(u) || import.meta.env.DEV ? u : `/_vercel/image?url=${encodeURIComponent(u)}&w=${w}&q=${q}`
