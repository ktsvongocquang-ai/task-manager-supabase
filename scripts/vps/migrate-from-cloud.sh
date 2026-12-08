#!/usr/bin/env bash
# Chuyển dữ liệu app Sdqh từ Supabase cloud sang Supabase tự chạy trên VPS (/docker/supabase).
# Chạy trên VPS bằng root:  bash migrate-from-cloud.sh
# Script hỏi chuỗi kết nối database cũ (không lưu ra file). Không xoá gì ở Supabase cloud.
# Các bước: kiểm tra -> dump (auth.users/identities, public, storage.buckets) -> đổi link ảnh
#           -> nạp vào VPS -> chép file storage qua API -> đối chiếu số dòng.
set -uo pipefail

NEW_BASE="https://api.dqhsever.cloud"
SB_DIR=/docker/supabase
W=/root/mig
mkdir -p "$W"; cd "$W"
log() { printf '\n== %s\n' "$*"; }

[ -f "$SB_DIR/.env" ] || { echo "Không thấy $SB_DIR/.env"; exit 1; }
SERVICE_KEY=$(grep -E '^SERVICE_ROLE_KEY=' "$SB_DIR/.env" | cut -d= -f2-)
[ -n "$SERVICE_KEY" ] || { echo "Không đọc được SERVICE_ROLE_KEY trên VPS"; exit 1; }

if [ -z "${OLD_DB:-}" ]; then
  echo "Dán CHUỖI KẾT NỐI Supabase cũ: Connect > Direct > Session pooler > nút copy cạnh chuỗi postgresql://... (đã có mật khẩu)."
  read -rsp "Dán rồi Enter, chữ sẽ không hiện ra: " OLD_PW; echo
  OLD_PW=$(printf '%s' "$OLD_PW" | tr -d '\r\n' | sed 's/^ *//;s/ *$//')
  case "$OLD_PW" in
    postgres://*|postgresql://*) OLD_DB="$OLD_PW" ;;  # dán cả chuỗi kết nối (nút Copy trong Supabase) cũng được
    *) echo "Cần dán cả chuỗi bắt đầu bằng postgresql:// (đã nhận ${#OLD_PW} ký tự)."; exit 1 ;;
  esac
  echo "(đã nhận ${#OLD_PW} ký tự)"
  unset OLD_PW
fi
[ -n "$OLD_DB" ] || { echo "Chưa có chuỗi kết nối."; exit 1; }
OLD_REF=$(printf '%s' "$OLD_DB" | sed -n 's#^postgres[a-z]*://postgres\.\([a-z0-9]*\):.*#\1#p')
[ -n "$OLD_REF" ] || { echo "Không đọc được mã project trong chuỗi kết nối."; exit 1; }
OLD_HOST="$OLD_REF.supabase.co"
echo "Project cũ: $OLD_REF"

IMG=$(docker inspect supabase-db --format '{{.Config.Image}}')
pgc() { docker run --rm -i --network host -v "$W:/w" --entrypoint "$1" "$IMG" "${@:2}"; }
newsql() { docker exec -i supabase-db psql -U postgres -d postgres -v ON_ERROR_STOP=0 "$@"; }

log "Kiểm tra kết nối"
ok=0
for i in 1 2 3 4; do
  if pgc psql "$OLD_DB" -Atc "select 'cloud ' || version();"; then ok=1; break; fi
  [ $i -lt 4 ] && { echo "Chưa vào được, thử lại sau 30 giây (mật khẩu vừa đổi cần 1-2 phút)..."; sleep 30; }
done
[ $ok = 1 ] || { echo "Không kết nối được database cũ. Kiểm tra lại mật khẩu."; exit 1; }
newsql -Atc "select 'vps ' || version();"
N_PUBLIC=$(newsql -Atc "select count(*) from pg_tables where schemaname='public';")
N_USERS=$(newsql -Atc "select count(*) from auth.users;")
if [ "${FORCE:-0}" != "1" ] && { [ "$N_PUBLIC" != "0" ] || [ "$N_USERS" != "0" ]; }; then
  echo "VPS đã có dữ liệu (bảng public: $N_PUBLIC, user: $N_USERS). Dừng để không nhập chồng. Chạy lại với FORCE=1 nếu chắc chắn."
  exit 1
fi

log "Dump từ cloud"
pgc pg_dump "$OLD_DB" --data-only --column-inserts --no-owner -t auth.users -t auth.identities -f /w/auth.sql || exit 1
pgc pg_dump "$OLD_DB" -n public --no-owner --no-acl -f /w/public.sql || exit 1
pgc pg_dump "$OLD_DB" --data-only --column-inserts --no-owner -t storage.buckets -f /w/buckets.sql || exit 1
pgc psql "$OLD_DB" -At -c "select format('drop policy if exists %I on %I.%I; create policy %I on %I.%I as %s for %s to %s %s %s;', policyname, schemaname, tablename, policyname, schemaname, tablename, permissive, cmd, array_to_string(roles, ','), case when qual is not null then 'using (' || qual || ')' else '' end, case when with_check is not null then 'with check (' || with_check || ')' else '' end) from pg_policies where schemaname='storage';" > storage_policies.sql || exit 1
pgc psql "$OLD_DB" -At -F $'\t' -c "select bucket_id, name, coalesce(metadata->>'mimetype','application/octet-stream') from storage.objects where name not like '%.emptyFolderPlaceholder' order by 1,2;" > objects.tsv || exit 1
COUNTQ="select table_name || chr(9) || (xpath('/row/c/text()', query_to_xml(format('select count(*) as c from public.%I', table_name), false, true, '')))[1]::text from information_schema.tables where table_schema='public' and table_type='BASE TABLE' order by 1;"
pgc psql "$OLD_DB" -At -c "$COUNTQ" > counts_cloud.tsv
pgc psql "$OLD_DB" -At -c "select id || ' public=' || public from storage.buckets;" > buckets.txt
echo "Bucket:"; cat buckets.txt
echo "Số file storage: $(wc -l < objects.tsv)"
ls -la *.sql

log "Đổi link ảnh sang $NEW_BASE"
for f in public.sql auth.sql buckets.sql storage_policies.sql; do sed -i "s#https://$OLD_HOST#$NEW_BASE#g" "$f"; done
grep -c "$OLD_HOST" public.sql || true

log "Nạp vào VPS"
newsql -q -f - < auth.sql > restore_auth.log 2>&1
newsql -q -f - < public.sql > restore_public.log 2>&1
newsql -q -f - < buckets.sql > restore_buckets.log 2>&1
newsql -q -f - < storage_policies.sql > restore_storage_policies.log 2>&1
# Quyền mặc định giống Supabase cloud cho các bảng vừa tạo
newsql -q <<'SQL' > restore_grants.log 2>&1
grant usage on schema public to anon, authenticated, service_role;
grant all on all tables in schema public to anon, authenticated, service_role;
grant all on all sequences in schema public to anon, authenticated, service_role;
grant all on all functions in schema public to anon, authenticated, service_role;
alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
notify pgrst, 'reload schema';
SQL
for f in restore_*.log; do echo "$f: $(grep -c ERROR "$f") lỗi"; grep ERROR "$f" | sort | uniq -c | head -8; done

log "Chép file storage"
python3 - "$OLD_HOST" "$SERVICE_KEY" <<'PY'
import sys, csv, urllib.request, urllib.parse
old, key = sys.argv[1], sys.argv[2]
ok = fail = 0; bad = []
for row in csv.reader(open('objects.tsv'), delimiter='\t'):
    if len(row) < 3: continue
    bucket, name, mime = row
    path = urllib.parse.quote(name)
    try:
        data = urllib.request.urlopen(f"https://{old}/storage/v1/object/public/{bucket}/{path}", timeout=60).read()
        req = urllib.request.Request(f"http://127.0.0.1:8000/storage/v1/object/{bucket}/{path}", data=data, method='POST',
            headers={'Authorization': 'Bearer ' + key, 'apikey': key, 'Content-Type': mime, 'x-upsert': 'true'})
        urllib.request.urlopen(req, timeout=60).read(); ok += 1
    except Exception as e:
        fail += 1; bad.append(f"{bucket}/{name}: {e}")
    if (ok + fail) % 50 == 0: print(f"  {ok + fail} file...", flush=True)
open('storage_fail.txt', 'w').write('\n'.join(bad))
print(f"File chép được: {ok}, lỗi: {fail} (xem /root/mig/storage_fail.txt)")
PY

log "Đối chiếu số dòng (cloud -> VPS)"
newsql -At -c "$COUNTQ" > counts_vps.tsv
while IFS=$'\t' read -r t n; do
  m=$(awk -F'\t' -v t="$t" '$1==t{print $2}' counts_vps.tsv)
  [ "$n" = "$m" ] && s=OK || s="LỆCH"
  printf '%-40s %8s %8s  %s\n' "$t" "$n" "$m" "$s"
done < counts_cloud.tsv
echo "user: cloud $(pgc psql "$OLD_DB" -Atc 'select count(*) from auth.users') / vps $(newsql -Atc 'select count(*) from auth.users')"
log "Xong. Nhật ký ở /root/mig"
