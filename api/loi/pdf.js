// /l/<token>.pdf (rewrite → /api/loi/pdf) — PDF lỗi đang mở của 1 đội (hoặc mọi đội) ở 1 công trình, mở thẳng trên điện thoại.
// Không cần đăng nhập: token có ký (lib/core/share.js), hết hạn sau 30 ngày, chỉ xem được đúng đội/công trình đã ký.
// Mỗi lần mở là danh sách mới nhất. Bot Zalo gửi link này thay cho link ảnh dài.
import { CoreError } from '../../lib/core/db.js';
import { renderDefectsPdfFromToken } from '../../lib/core/defectsPdf.js';
import { embeddedFontCss, renderHtmlToPdf } from '../../lib/khai-toan/pdf.js';

const hits = new Map();
function limited(ip) {
  const now = Date.now(), r = hits.get(ip);
  if (!r || now > r.reset) { hits.set(ip, { n: 1, reset: now + 60_000 }); return false; }
  r.n++; return r.n > Number(process.env.LOI_PDF_RATE_LIMIT || 20);
}

export default async function handler(req, res) {
  const ip = String(req.headers['x-real-ip'] || req.headers['x-forwarded-for'] || 'x').split(',')[0].trim();
  const fail = (status, msg) => { res.statusCode = status; res.setHeader('Content-Type', 'text/plain; charset=utf-8'); res.setHeader('Cache-Control', 'no-store'); res.end(msg); };
  if (req.method !== 'GET' && req.method !== 'HEAD') return fail(405, 'Chỉ mở bằng GET');
  if (limited(ip)) return fail(429, 'Mở quá nhiều lần, thử lại sau 1 phút');
  const u = new URL(req.url || '/', 'http://x');
  const token = u.searchParams.get('t') || (u.pathname.match(/\/(?:api\/loi|l)\/([^/]+?)\.pdf$/) || [])[1];
  try {
    const { pdf, filename } = await renderDefectsPdfFromToken(token, { fontCss: embeddedFontCss, toPdf: html => renderHtmlToPdf(html, { timeout: 20000 }) });
    res.statusCode = 200;
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="${filename}"`);
    res.setHeader('Cache-Control', 'private, max-age=60');
    res.end(pdf);
  } catch (e) {
    if (e instanceof CoreError) return fail(e.status || 400, e.message);
    console.error('[loi-pdf]', e);
    return fail(500, 'Không tạo được PDF, thử lại sau');
  }
}
