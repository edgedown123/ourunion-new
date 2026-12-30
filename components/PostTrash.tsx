import React, { useEffect, useRef, useState } from 'react';

type TrashRow = { id: string; title: string; post_type: string; author: string; deleted_by: string; deleted_at: string; expires_at: string };
const labels: Record<string, string> = {
  notice_all: '공지사항', family_events: '경조사', free: '자유게시판',
  questions: '아무거나 질문', resources: '정보/자료', dispatch_jinkwan: '진관 배차표',
  dispatch_dobong: '도봉 배차표', dispatch_songpa: '송파 배차표'
};
const date = (value: string) => new Date(value).toLocaleString('ko-KR', { timeZone: 'Asia/Seoul' });

async function request(password: string, action: string, postId?: string) {
  const response = await fetch('/api/admin-trash', {
    method: 'POST', cache: 'no-store', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password, action, postId })
  });
  const result = await response.json().catch(() => null);
  if (!response.ok || !result?.ok) throw new Error(result?.error || '휴지통 서버 연결에 실패했습니다.');
  return result;
}

export default function PostTrash({ onPostsChanged }: { onPostsChanged: () => void | Promise<void> }) {
  const [password, setPassword] = useState('');
  const [input, setInput] = useState('');
  const [rows, setRows] = useState<TrashRow[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [now, setNow] = useState(Date.now());
  const busyRef = useRef(false);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  const liveRows = rows.filter(p => Date.parse(p.expires_at) > now);
  const load = async (key: string) => {
    if (busyRef.current) return;
    busyRef.current = true; setBusy(true); setError('');
    try {
      const result = await request(key, 'list');
      setRows(result.posts || []); setPassword(key); setInput('');
      setNow(Date.now());
    } catch (e: any) { setError(e.message); }
    finally { busyRef.current = false; setBusy(false); }
  };
  const act = async (row: TrashRow, action: 'restore' | 'purge') => {
    if (busyRef.current) return;
    if (!window.confirm(action === 'restore' ? '이 게시글을 원래 게시판으로 복구하시겠습니까?' : '영구삭제하면 복구할 수 없습니다. 계속하시겠습니까?')) return;
    busyRef.current = true; setBusy(true); setError('');
    try {
      await request(password, action, row.id);
      setRows(prev => prev.filter(p => p.id !== row.id));
      if (action === 'restore') await onPostsChanged();
      alert(action === 'restore' ? '복구가 완료되었습니다.' : '영구삭제가 완료되었습니다.');
    } catch (e: any) { setError(e.message); }
    finally { busyRef.current = false; setBusy(false); }
  };
  const lock = () => { setPassword(''); setInput(''); setRows([]); setError(''); };
  return (
    <section className="bg-white rounded-[2.5rem] border border-red-100 shadow-sm overflow-hidden">
      <div className="p-5 sm:p-8 border-b bg-red-50/30">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 className="font-black text-red-900"><i className="fas fa-trash-alt mr-3"></i>휴지통</h3>
          {password && <div className="flex items-center gap-3 text-xs font-bold">
            <span className="text-red-500">{liveRows.length}개</span>
            <button disabled={busy} onClick={() => load(password)} className="text-sky-600 disabled:opacity-50">새로고침</button>
            <button disabled={busy} onClick={lock} className="text-gray-600 disabled:opacity-50">잠그기</button>
          </div>}
        </div>
        <p className="mt-2 text-xs text-gray-500 leading-relaxed">삭제된 일반 게시글은 14일간 서버에 보관되며 기간이 지나면 자동 영구삭제됩니다. 배차표의 기존 5일 자동 정리 정책은 유지됩니다.</p>
      </div>
      {error && <p role="alert" className="px-5 sm:px-8 pt-4 text-sm text-red-600 break-words">{error}</p>}
      {!password ? (
        <form onSubmit={e => { e.preventDefault(); if (input) void load(input); }} className="p-5 sm:p-8 space-y-3">
          <label htmlFor="trash-password" className="block text-sm font-bold text-gray-700">휴지통 전용 관리자 비밀번호</label>
          <div className="flex flex-col sm:flex-row gap-2">
            <input id="trash-password" type="password" inputMode="numeric" autoComplete="off" value={input} onChange={e => setInput(e.target.value)} className="min-w-0 flex-1 border rounded-xl px-3 py-3 text-sm" required disabled={busy} />
            <button type="submit" disabled={busy || !input} className="bg-sky-500 text-white rounded-xl px-5 py-3 text-sm font-bold disabled:opacity-50">{busy ? '확인 중...' : '휴지통 열기'}</button>
          </div>
        </form>
      ) : (
        <div className="max-h-96 overflow-y-auto divide-y divide-gray-100">
          {busy && <p role="status" className="px-5 pt-3 text-xs text-gray-500">처리 중...</p>}
          {!liveRows.length && !busy && <p className="p-8 text-center text-gray-400 text-sm">휴지통이 비어 있습니다.</p>}
          {liveRows.map(p => (
            <div key={p.id} className="p-5 sm:px-8 flex flex-col sm:flex-row sm:items-center gap-3 justify-between">
              <div className="min-w-0 space-y-1">
                <span className="text-xs font-bold text-sky-600">{labels[p.post_type] || p.post_type}</span>
                <p className="font-bold text-gray-800 break-words">{p.title}</p>
                <p className="text-xs text-gray-500 break-words">작성자: {p.author} · 삭제: {p.deleted_by.split(' (')[0]}</p>
                <p className="text-xs text-gray-500">삭제 일시: {date(p.deleted_at)}</p>
                <p className="text-xs text-red-600">복구 기한: {date(p.expires_at)}</p>
              </div>
              <div className="flex gap-2 shrink-0">
                <button disabled={busy} onClick={() => act(p, 'restore')} className="px-4 py-2 rounded-lg bg-sky-50 text-sky-700 text-xs font-black disabled:opacity-50">복구</button>
                <button disabled={busy} onClick={() => act(p, 'purge')} className="px-4 py-2 rounded-lg bg-red-50 text-red-700 text-xs font-black disabled:opacity-50">영구삭제</button>
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
