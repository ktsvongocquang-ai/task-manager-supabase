// Chuyển giọng nói thành chữ (tiếng Việt) bằng Gemini. App thu âm trong lúc giữ nút mic rồi gửi lên đây —
// không phụ thuộc "nhận dạng giọng nói" của Safari (hay điếc trên iPhone khi camera đang chạy).
import { CoreError } from './db.js';

const MAX_B64 = 3 * 1024 * 1024;   // ~2 MB âm thanh ≈ vài phút nói, vượt thì từ chối
const PROMPT = 'Chép lại CHÍNH XÁC lời nói tiếng Việt trong đoạn ghi âm này (đây là giám sát công trình mô tả lỗi thi công). '
  + 'Chỉ trả về đúng câu nói, không giải thích, không thêm dấu ngoặc. Giữ nguyên số đo, tên vật liệu, tên khu vực. '
  + 'Nếu không có lời nói rõ ràng thì trả về chuỗi rỗng.';

export async function transcribeAudio(b64, mime) {
  const data = String(b64 || '');
  if (!data) throw new CoreError(400, 'Thiếu âm thanh');
  if (data.length > MAX_B64) throw new CoreError(413, 'Ghi âm quá dài');
  const key = process.env.GEMINI_API_KEY || process.env.VITE_GEMINI_API_KEY;
  if (!key) throw new CoreError(500, 'Chưa cấu hình GEMINI_API_KEY');
  const { GoogleGenAI } = await import('@google/genai');
  const ai = new GoogleGenAI({ apiKey: key });
  const base = String(mime || 'audio/mp4').split(';')[0].trim().toLowerCase();
  // iPhone thu ra audio/mp4 (AAC): thử đúng tên, lỗi thì thử tên khác
  const tries = base === 'audio/mp4' ? ['audio/mp4', 'audio/aac'] : [base];
  let lastErr = null;
  for (const m of tries) {
    try {
      const r = await ai.models.generateContent({
        model: process.env.STT_MODEL || 'gemini-2.5-flash',
        contents: [{ role: 'user', parts: [{ text: PROMPT }, { inlineData: { mimeType: m, data } }] }],
        config: { temperature: 0, thinkingConfig: { thinkingBudget: 0 } },
      });
      return String(r.text || '').replace(/^["“”\s]+|["“”\s]+$/g, '').trim();
    } catch (e) { lastErr = e; }
  }
  throw new CoreError(502, 'Không chuyển được giọng nói: ' + String(lastErr?.message || lastErr).slice(0, 120));
}
