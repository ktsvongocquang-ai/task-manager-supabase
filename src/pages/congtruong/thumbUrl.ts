/** Link ảnh thu nhỏ qua bộ tối ưu ảnh của Vercel (vercel.json cho phép *.supabase.co và máy chủ riêng api.dqhsever.cloud, cỡ 300/600…). Ảnh blob:/máy cục bộ giữ nguyên. */
const HOSTS = /^https:\/\/([^/]+\.supabase\.co|api\.dqhsever\.cloud)\//
export const thumbUrl = (u: string, w = 300, q = 60): string =>
    !u || !HOSTS.test(u) || import.meta.env.DEV ? u : `/_vercel/image?url=${encodeURIComponent(u)}&w=${w}&q=${q}`
