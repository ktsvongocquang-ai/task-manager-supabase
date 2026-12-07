// Supabase giả cho test kho lỗi: chỉ đủ select/update 1 dòng construction_tasks theo id.
export const rows = new Map();
export const supabase = {
  rpc: async () => ({ data: null, error: { message: 'Could not find the function in the schema cache' } }),
  from(table) {
    const q = { table, filters: {}, patch: null };
    const api = {
      select() { return api; },
      update(p) { q.patch = p; return api; },
      eq(col, v) { q.filters[col] = v; if (q.patch) { const r = rows.get(v); if (r) Object.assign(r, structuredClone(q.patch)); return Promise.resolve({ error: r ? null : { message: 'not found' } }); } return api; },
      single() { const r = rows.get(q.filters.id); return Promise.resolve(r ? { data: structuredClone(r), error: null } : { data: null, error: { message: 'not found' } }); },
    };
    return api;
  },
  storage: { from() { return { upload: async () => ({ error: null }), getPublicUrl: () => ({ data: { publicUrl: 'https://x/y' } }) }; } },
};
export const uploadImageToStorage = async () => 'https://x/y';
export const uploadFile = async () => 'https://x/y';
