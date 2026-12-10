// PDF lỗi thi công dựng trên SERVER (để bot Zalo gửi link PDF, không cần điện thoại):
// 6 lỗi/trang, ảnh lớn có mã lỗi, vị trí, hạng mục, hạn. Link luôn ra danh sách MỚI NHẤT (lỗi đã đóng tự biến mất).
import { verifyLoi } from './share.js';
import { defectRowsForPdf } from './defects.js';

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const ddmmyyyy = d => (d ? `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}` : '');

/** Ảnh → data: URL (PDF không tải mạng lúc in). Ảnh lỗi/không tải được thì để ô trống. */
async function inline(url) {
  if (!url || !/^https:\/\//.test(url)) return null;
  const ctl = new AbortController(); const tm = setTimeout(() => ctl.abort(), 8000);
  try {
    const r = await fetch(url, { signal: ctl.signal });
    const type = (r.headers.get('content-type') || '').split(';')[0];
    if (!r.ok || !type.startsWith('image/')) return null;
    const buf = Buffer.from(await r.arrayBuffer());
    if (buf.length > 6 * 1024 * 1024) return null;
    return `data:${type};base64,${buf.toString('base64')}`;
  } catch { return null; } finally { clearTimeout(tm); }
}

export function buildDefectsHtml({ projectName, team, today, items, fontCss = '' }) {
  const cards = items.map(it => `
    <div class="card">
      <div class="ph">${it.img ? `<img src="${it.img}">` : '<span>Không có ảnh</span>'}<b class="code ${it.status === 'FIXING' ? 'wait' : ''}">${esc(it.ma)}</b>${it.imgAfter ? `<img class="after" src="${it.imgAfter}"><i>Sau</i>` : ''}</div>
      <div class="t">${esc(it.mo_ta)}</div>
      ${it.vi_tri ? `<div class="loc">Vị trí: ${esc(it.vi_tri)}</div>` : ''}
      <div class="meta">${esc([it.hang_muc, team === '*' && it.doi ? 'Đội: ' + it.doi : '', it.han ? 'Hạn ' + ddmmyyyy(it.han) + (it.qua_han ? ' (QUÁ HẠN)' : '') : '', it.status === 'FIXING' ? 'Đã báo sửa, chờ kiểm' : 'Chưa sửa'].filter(Boolean).join(' · '))}</div>
    </div>`).join('');
  const code0 = items[0]?.ma || 'SN-1012-01';
  return `<!doctype html><html><head><meta charset="utf-8"><style>${fontCss}
@page{size:A4;margin:11mm 10mm 12mm}
*{box-sizing:border-box}body{margin:0;font-family:'Be Vietnam Pro',Arial,sans-serif;color:#1b1b1b;font-size:10.5pt}
.bar{height:4px;background:#7A1216;margin:-2mm 0 4mm}
h1{font-size:17pt;margin:0 0 1mm}.p{color:#7A1216;font-weight:600;font-size:12pt}
.sub{color:#555;margin:1mm 0 2mm}.note{font-size:9.5pt;color:#333;border-bottom:1px solid #e6e2da;padding-bottom:3mm;margin-bottom:4mm}
.grid{display:grid;grid-template-columns:1fr 1fr;gap:5mm 5mm}
.card{break-inside:avoid;page-break-inside:avoid}
.ph{position:relative;height:56mm;background:#f4f2ee;display:flex;align-items:center;justify-content:center;color:#999;overflow:hidden}
.ph img{width:100%;height:100%;object-fit:cover}.ph img.after{position:absolute;right:0;top:0;width:50%;border-left:2px solid #fff}
.ph i{position:absolute;right:2mm;top:2mm;background:#3FA86B;color:#fff;font-style:normal;font-weight:700;font-size:8.5pt;padding:.5mm 2mm}
.code{position:absolute;left:2mm;top:2mm;background:#C8102E;color:#fff;font-size:12pt;padding:.8mm 2.5mm;border:1.5px solid #fff}.code.wait{background:#B7791F}
.t{font-weight:700;font-size:11pt;margin-top:2mm;line-height:1.3}.loc{color:#7A1216;font-weight:600;font-size:9.5pt;margin-top:.5mm}.meta{color:#555;font-size:9pt;margin-top:.5mm}
.empty{padding:20mm 0;text-align:center;color:#3FA86B;font-weight:700;font-size:13pt}
</style></head><body>
<div class="bar"></div>
<h1>DANH SÁCH LỖI CẦN KHẮC PHỤC</h1>
<div class="p">${esc(projectName)}</div>
<div class="sub">Gửi: ${esc(team === '*' ? 'Tất cả các đội' : team)} · Ngày: ${ddmmyyyy(today)} · ${items.length} lỗi đang mở</div>
<div class="note">Sửa đúng hạn. Sửa xong nhắn vào nhóm Zalo: mã lỗi + "xong" KÈM ẢNH sau khi sửa (VD "${esc(code0)} xong"). Lỗi chỉ đóng khi giám sát DQH kiểm tra tại chỗ.</div>
${items.length ? `<div class="grid">${cards}</div>` : '<div class="empty">Không còn lỗi đang mở. Cảm ơn đội!</div>'}
</body></html>`;
}

/** Từ token → PDF. Trả { pdf, filename }. */
export async function renderDefectsPdfFromToken(token, render) {
  const t = verifyLoi(token);
  const { projectName, team, today, items } = await defectRowsForPdf({ idPrefix: t.idPrefix, teamH: t.team });
  const p = { t: team };
  if (items.length > 60) items.length = 60;
  const withImg = [];
  for (let i = 0; i < items.length; i += 6) {
    const chunk = await Promise.all(items.slice(i, i + 6).map(async it => ({ ...it, img: await inline(it.anh_loi), imgAfter: it.status === 'FIXING' ? await inline(it.anh_sua) : null })));
    withImg.push(...chunk);
  }
  const html = buildDefectsHtml({ projectName, team: p.t, today, items: withImg, fontCss: render.fontCss() });
  const pdf = await render.toPdf(html);
  const slug = s => String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D').replace(/[^\w\s-]/g, '').replace(/\s+/g, ' ').trim();
  return { pdf, filename: `Loi ${slug(p.t === '*' ? 'tat ca doi' : p.t)} ${slug(projectName)} ${today}.pdf` };
}

