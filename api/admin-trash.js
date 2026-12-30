import { createHash, timingSafeEqual } from 'node:crypto';
import { createClient } from '@supabase/supabase-js';

const hash = value => createHash('sha256').update(value).digest();
export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  const fail = (status, error) => res.status(status).json({ ok: false, error });
  if (req.method !== 'POST') return fail(405, '허용되지 않는 요청입니다.');
  const secret = process.env.TRASH_ADMIN_PASSWORD;
  if (!secret || (!/^\d{4}$/.test(secret) && secret.length < 16))
    return fail(503, '휴지통 관리자 비밀번호 설정이 필요합니다.');
  let body;
  try { body = typeof req.body === 'string' ? JSON.parse(req.body) : req.body; }
  catch { return fail(400, '잘못된 요청입니다.'); }
  if (typeof body?.password !== 'string' || body.password.length > 1024)
    return fail(400, '올바른 비밀번호를 입력해 주세요.');

  const { SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY } = process.env;
  if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY)
    return fail(503, 'Supabase 서버 연결 설정을 확인해 주세요.');
  try {
    const db = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });
    // Always consult the durable database guard before accepting a PIN.
    // Do not fall back to unrestricted attempts if the guard is unavailable.
    const matches = timingSafeEqual(hash(body.password), hash(secret));
    const { data: authStatus, error: authError } = await db.rpc('check_trash_pin_attempt', { p_matches: matches });
    if (authError) throw authError;
    if (authStatus === 'locked') return fail(429, '비밀번호 입력 실패가 누적되어 휴지통이 잠겼습니다. 잠시 후 다시 시도해 주세요.');
    if (authStatus === 'invalid') return fail(401, '휴지통 비밀번호가 일치하지 않습니다.');
    if (authStatus !== 'ok' || !matches) return fail(503, '휴지통 인증 설정을 확인해 주세요.');

    if (body.action === 'list') {
      const rows = [];
      const now = new Date().toISOString();
      for (let offset = 0; ; offset += 200) {
        const { data, error } = await db.from('post_trash')
          .select('id,title,post_type,author,deleted_by,deleted_at,expires_at')
          .gt('expires_at', now).order('deleted_at', { ascending: false })
          .order('id').range(offset, offset + 199);
        if (error) throw error;
        rows.push(...(data || []));
        if (!data || data.length < 200) break;
      }
      return res.status(200).json({ ok: true, posts: rows });
    }
    if (typeof body.postId !== 'string' || !body.postId) return fail(400, '게시글 ID가 없습니다.');
    if (body.action === 'restore') {
      const { data, error } = await db.rpc('restore_trashed_post', { p_post_id: body.postId });
      if (error) throw error;
      if (data !== true) return fail(409, '보관 기간이 지났거나 이미 처리된 게시글입니다.');
      return res.status(200).json({ ok: true });
    }
    if (body.action === 'purge') {
      const { data, error } = await db.from('post_trash').delete()
        .eq('id', body.postId).select('id').maybeSingle();
      if (error) throw error;
      if (!data) return fail(409, '이미 처리된 게시글입니다.');
      return res.status(200).json({ ok: true });
    }
    return fail(400, '지원하지 않는 작업입니다.');
  } catch (err) {
    console.error('Admin trash operation failed:', err?.code || 'unknown');
    return fail(500, '휴지통 처리에 실패했습니다. Supabase SQL 적용 여부를 확인해 주세요.');
  }
}
