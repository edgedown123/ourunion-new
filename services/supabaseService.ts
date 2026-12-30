
import { createClient } from '@supabase/supabase-js';
import type { Post, Member, SiteSettings } from '../types';

// --------------------------------------
// Supabase 연결 (Vite 환경변수)
// --------------------------------------
const env = typeof import.meta !== 'undefined' ? (import.meta as any).env : undefined;

const supabaseUrl = env?.VITE_SUPABASE_URL || '';
const supabaseAnonKey = env?.VITE_SUPABASE_ANON_KEY || '';

export const isSupabaseEnabled = () =>
  supabaseUrl.length > 0 &&
  supabaseAnonKey.length > 0 &&
  supabaseUrl !== 'undefined' &&
  supabaseAnonKey !== 'undefined';

export const supabase = isSupabaseEnabled()
  ? createClient(supabaseUrl, supabaseAnonKey, {
  global: {
    fetch: (url, options) => fetch(url as any, { ...(options as any), cache: 'no-store' as any }),
  },
})
  : null;

// --------------------------------------
// Auth helpers (A안: Supabase Auth + members.isApproved로 접근 제어)
// --------------------------------------
export const getAuthSession = async () => {
  if (!supabase) return null;
  const { data, error } = await supabase.auth.getSession();
  if (error) {
    console.error('세션 조회 실패:', error);
    return null;
  }
  return data.session;
};

export const signUpWithEmail = async (email: string, password: string) => {
  if (!supabase) throw new Error('Supabase is not enabled');
  return await supabase.auth.signUp({ email, password });
};

export const signInWithEmailPassword = async (email: string, password: string) => {
  if (!supabase) throw new Error('Supabase is not enabled');
  return await supabase.auth.signInWithPassword({ email, password });
};

export const signOut = async () => {
  if (!supabase) return;
  const { error } = await supabase.auth.signOut();
  if (error) console.error('로그아웃 실패:', error);
};

// --------------------------------------
// Password recovery helpers
// --------------------------------------
export const requestPasswordResetEmail = async (email: string, redirectTo?: string) => {
  if (!supabase) throw new Error('Supabase is not enabled');
  return await supabase.auth.resetPasswordForEmail(email, redirectTo ? { redirectTo } : undefined);
};

export const updateMyPassword = async (newPassword: string) => {
  if (!supabase) throw new Error('Supabase is not enabled');
  return await supabase.auth.updateUser({ password: newPassword });
};

export const onAuthStateChange = (
  callback: Parameters<NonNullable<typeof supabase>['auth']['onAuthStateChange']>[0]
) => {
  if (!supabase) return { data: { subscription: { unsubscribe: () => {} } } } as any;
  return supabase.auth.onAuthStateChange(callback);
};

export const fetchMemberByIdFromCloud = async (id: string): Promise<Member | null> => {
  if (!supabase) return null;
  try {
    const { data, error } = await supabase
      .from('members')
      .select('*')
      .eq('id', id)
      .single();

    if (error) throw error;
    if (!data) return null;

    const { created_at, ...rest } = data as any;
    return {
      ...rest,
      signupDate: created_at || (data as any).signupDate,
    } as Member;
  } catch (err) {
    console.error('클라우드 회원 단건 조회 실패:', err);
    return null;
  }
};

// --------------------------------------
// 게시글 동기화
// --------------------------------------
export const fetchPostsFromCloud = async (): Promise<Post[] | null> => {
  if (!supabase) return null;

  try {
    const { data, error } = await supabase
      .from('posts')
      .select('id, type, title, author, created_at, views, pinned, pinned_at')
      .order('created_at', { ascending: false });

    if (error) throw error;

    return (data ?? []).map((p: any) => ({
      ...p,
      createdAt: p.created_at || p.createdAt,
      pinned: p.pinned ?? false,
      pinnedAt: p.pinned_at ?? p.pinnedAt ?? null,
    })) as Post[];
  } catch (err) {
    console.error('클라우드 게시글 로드 실패:', err);
    return null;
  }
};



export const fetchPostByIdFromCloud = async (id: string, publicNoticeOnly = false): Promise<Post | null> => {
  if (!supabase) return null;
  try {
    // 비회원 요청은 공개 공고/공지 유형으로 제한하고 관리용 비밀번호는 가져오지 않는다.
    const fields = publicNoticeOnly
      ? 'id, type, title, content, author, created_at, views, attachments, comments, pinned, pinned_at'
      : 'id, type, title, content, author, created_at, views, attachments, password, comments, pinned, pinned_at';
    const query = supabase.from('posts').select(fields).eq('id', id);
    const scopedQuery = publicNoticeOnly ? query.eq('type', 'notice_all') : query;
    const { data, error } = await scopedQuery.single();

    if (error) throw error;
    if (!data) return null;

    const p: any = data;
    return {
      ...p,
      createdAt: p.created_at || p.createdAt,
      pinned: p.pinned ?? false,
      pinnedAt: p.pinned_at ?? p.pinnedAt ?? null,
    } as Post;
  } catch (err) {
    console.error('클라우드 게시글 단건 조회 실패:', err);
    return null;
  }
};

export const updatePostViewsInCloud = async (id: string, views: number) => {
  if (!supabase) return;
  try {
    const { error } = await supabase
      .from('posts')
      .update({ views })
      .eq('id', id);
    if (error) throw error;
  } catch (err) {
    console.error('클라우드 조회수 업데이트 실패:', err);
  }
};

export const savePostToCloud = async (post: Post) => {
  if (!supabase) return post;

  const payload = {
    id: post.id,
    type: post.type,
    title: post.title,
    content: post.content,
    author: post.author,
    created_at: post.createdAt,
    views: post.views,
    attachments: post.attachments,
    password: post.password,
    comments: post.comments,
    pinned: post.pinned ?? false,
    pinned_at: post.pinnedAt ?? null,
  };

  try {
    // upsert는 RLS 환경에서 select/update 권한까지 엮여 예상치 못하게 막히는 경우가 있어
    // 신규 글은 insert, 수정 글은 update로 분리해 저장합니다.
    const { data: existing, error: existingError } = await supabase
      .from('posts')
      .select('id')
      .eq('id', post.id)
      .maybeSingle();

    if (existingError) throw existingError;

    const query = existing
      ? supabase.from('posts').update(payload).eq('id', post.id)
      : supabase.from('posts').insert(payload);

    const { error } = await query;
    if (error) throw error;

    return post;
  } catch (err) {
    console.error('클라우드 게시글 저장 실패:', err);
    throw err;
  }
};



const callAdminPostsApi = async (payload: Record<string, any>) => {
  const res = await fetch('/api/admin-posts', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });

  let data: any = null;
  try {
    data = await res.json();
  } catch {}

  if (!res.ok || data?.ok === false) {
    throw new Error(data?.error || '관리자 게시글 처리 중 오류가 발생했습니다.');
  }

  return data;
};

export const savePostAsAdmin = async (post: Post, adminPin: string) => {
  return await callAdminPostsApi({ action: 'save', adminPin, post });
};

export const deletePostAsAdmin = async (postId: string, adminPin: string) => {
  return await callAdminPostsApi({ action: 'delete', adminPin, postId });
};

export const setPostPinnedInCloud = async (id: string, pinned: boolean) => {
  if (!supabase) return;
  try {
    const payload: any = { pinned };
    payload.pinned_at = pinned ? new Date().toISOString() : null;
    const { error } = await supabase.from('posts').update(payload).eq('id', id);
    if (error) throw error;
  } catch (err) {
    console.error('클라우드 게시글 상단고정 설정 실패:', err);
  }
};

export const deletePostFromCloud = async (id: string) => {
  if (!supabase) throw new Error('Supabase 서버 연결이 필요합니다.');
  const { data, error } = await supabase.rpc('trash_post', { p_post_id: id });
  if (error) throw error;
  if (data !== true) throw new Error('삭제 권한이 없거나 이미 삭제된 게시글입니다.');
};

// --------------------------------------
// 회원 관리 동기화
// --------------------------------------
export const fetchMembersFromCloud = async (): Promise<Member[] | null> => {
  if (!supabase) return null;

  try {
    const { data, error } = await supabase
      .from('members')
      .select('*')
      .order('created_at', { ascending: false });

    if (error) throw error;

    // DB의 created_at 컬럼을 앱 내부에서 사용하는 signupDate로 변환하여 리턴
    return (data ?? []).map((m: any) => {
      const { created_at, ...rest } = m;
      return {
        ...rest,
        signupDate: created_at || m.signupDate
      };
    }) as Member[];
  } catch (err) {
    console.error('클라우드 회원 로드 실패:', err);
    return null;
  }
};

export const saveMemberToCloud = async (member: Member) => {
  if (!supabase) return;

  try {
    // 1. signupDate를 제외한 나머지 데이터 추출
    // 2. DB 스키마(created_at)에 맞춰 데이터 구성하여 upsert
    const { signupDate, ...dbMember } = member;
    
    const { error } = await supabase.from('members').upsert({
      ...dbMember,
      created_at: member.signupDate // signupDate를 created_at 컬럼에 저장
    });
    
    if (error) throw error;
    console.log(`회원 정보 클라우드 저장 완료: ${member.name}`);
  } catch (err) {
    console.error('클라우드 회원 저장 실패:', err);
    throw err; // 상위에서 에러를 인지할 수 있게 던짐
  }
};

export const deleteMemberFromCloud = async (id: string) => {
  if (!supabase) return;

  try {
    const { error } = await supabase.from('members').delete().eq('id', id);
    if (error) throw error;
  } catch (err) {
    console.error('클라우드 회원 삭제 실패:', err);
  }
};

// --------------------------------------
// 사이트 설정 동기화
// --------------------------------------
// Settings cache: avoid repeatedly downloading large site_settings payloads.
let __settingsCache: { ts: number; value: SiteSettings | null } | null = null;
const SETTINGS_CACHE_KEY = 'union_settings';
const SETTINGS_CACHE_TS_KEY = 'union_settings_ts';
const SETTINGS_CACHE_TTL_MS = 10 * 60 * 1000; // 10 minutes

export const fetchSettingsFromCloud = async (): Promise<SiteSettings | null> => {
  if (!supabase) return null;

  // 0) Memory/localStorage cache first
  try {
    const now = Date.now();
    if (__settingsCache && now - __settingsCache.ts < SETTINGS_CACHE_TTL_MS) {
      return __settingsCache.value;
    }
    const tsRaw = localStorage.getItem(SETTINGS_CACHE_TS_KEY);
    const cachedRaw = localStorage.getItem(SETTINGS_CACHE_KEY);
    const ts = tsRaw ? Number(tsRaw) : 0;
    if (cachedRaw && ts && now - ts < SETTINGS_CACHE_TTL_MS) {
      const parsed = JSON.parse(cachedRaw) as SiteSettings;
      __settingsCache = { ts, value: parsed };
      return parsed;
    }
  } catch {
    // ignore cache failures
  }

  // 1) Prefer site_settings(id='main') if exists (matches your current DB)
  try {
    const { data, error } = await supabase
      .from('site_settings')
      .select('data, main_slogan, sub_slogan')
      .eq('id', 'main')
      .single();

    if (!error && data) {
      const base = (data.data ?? {}) as any;
      // If dedicated slogan columns exist, map them into settings (backward compatible)
      const merged = {
        ...base,
        ...(data.main_slogan ? { heroTitle: data.main_slogan } : {}),
        ...(data.sub_slogan ? { heroSubtitle: data.sub_slogan } : {}),
      };
      const result = merged as SiteSettings;
      try {
        __settingsCache = { ts: Date.now(), value: result };
        localStorage.setItem(SETTINGS_CACHE_KEY, JSON.stringify(result));
        localStorage.setItem(SETTINGS_CACHE_TS_KEY, String(Date.now()));
      } catch {
        // ignore
      }
      return result;
    }
  } catch {
    // ignore and fallback
  }

  // 2) Fallback to legacy settings table
  try {
    const { data, error } = await supabase
      .from('settings')
      .select('data')
      .eq('id', 'main')
      .single();

    if (error) throw error;
    const result = (data?.data ?? null) as SiteSettings | null;
    try {
      __settingsCache = { ts: Date.now(), value: result };
      if (result) localStorage.setItem(SETTINGS_CACHE_KEY, JSON.stringify(result));
      localStorage.setItem(SETTINGS_CACHE_TS_KEY, String(Date.now()));
    } catch {
      // ignore
    }
    return result;
  } catch (err) {
    console.error('클라우드 설정 로드 실패:', err);
    return null;
  }
};


export const saveSettingsToCloud = async (settings: SiteSettings) => {
  if (!supabase) return;

  // Always keep an object in data (site_settings.data is NOT NULL in your DB)
  const safeSettings: any = settings ?? {};

  // 1) Try saving to site_settings first
  try {
    // Read existing data so we don't accidentally erase fields written by other clients
    const { data: existing } = await supabase
      .from('site_settings')
      .select('data')
      .eq('id', 'main')
      .single();

    const existingData = (existing?.data ?? {}) as any;
    const merged = { ...existingData, ...safeSettings };

    const payload: any = { id: 'main', data: merged, updated_at: new Date().toISOString() };

    // Keep dedicated slogan columns in sync if present in your schema
    if (typeof (safeSettings as any).heroTitle === 'string') payload.main_slogan = (safeSettings as any).heroTitle;
    if (typeof (safeSettings as any).heroSubtitle === 'string') payload.sub_slogan = (safeSettings as any).heroSubtitle;

    const { error } = await supabase
      .from('site_settings')
      .upsert(payload);

    if (!error) return;
    // if error, fall through to legacy table
  } catch {
    // fall through
  }

  // 2) Legacy table fallback
  try {
    const { error } = await supabase
      .from('settings')
      .upsert({ id: 'main', data: safeSettings });

    if (error) throw error;
  } catch (err) {
    console.error('클라우드 설정 저장 실패:', err);
  }
};



// --------------------------------------
// 이미지 업로드 (Supabase Storage: site-assets)
// settings에는 base64 대신 URL을 저장하세요.
// --------------------------------------

type ResizeOptions = {
  maxWidth: number;
  maxHeight: number;
  jpegQuality: number; // 0~1
  preserveTallImages?: boolean; // 게시글의 세로형 안내 이미지 원본 유지
};

const DEFAULT_RESIZE_OPTIONS: ResizeOptions = {
  maxWidth: 1280,
  maxHeight: 1280,
  jpegQuality: 0.82,
};

/**
 * 업로드 전에 이미지 파일을 클라이언트에서 리사이즈/압축합니다.
 * - 사진(대부분 JPEG)은 JPEG로 저장(quality 적용)
 * - PNG는 PNG 유지(투명도 보존)
 * - 파일이 이미지가 아니거나, 이미 충분히 작으면 원본 반환
 */
const resizeImageBeforeUpload = async (
  file: File,
  options: Partial<ResizeOptions> = {}
): Promise<File> => {
  if (!file.type.startsWith('image/')) return file;

  const { maxWidth, maxHeight, jpegQuality, preserveTallImages } = { ...DEFAULT_RESIZE_OPTIONS, ...options };

  // 이미지 로드
  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('Failed to read image file'));
    reader.readAsDataURL(file);
  });

  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('Failed to load image'));
    image.src = dataUrl;
  });

  const srcW = img.naturalWidth || img.width;
  const srcH = img.naturalHeight || img.height;
  if (!srcW || !srcH) return file;

  // 게시글의 긴 세로 이미지(가로의 3배 이상, 5MB 이하)는 원본 그대로 업로드.
  // 일반 사진 및 홈페이지 설정용 이미지에는 기존 리사이즈 규칙을 유지.
  if (preserveTallImages && srcH >= srcW * 3 && file.size <= 5 * 1024 * 1024) {
    return file;
  }

  // 이미 충분히 작으면 원본 사용
  if (srcW <= maxWidth && srcH <= maxHeight) return file;

  const ratio = Math.min(maxWidth / srcW, maxHeight / srcH);
  const dstW = Math.max(1, Math.round(srcW * ratio));
  const dstH = Math.max(1, Math.round(srcH * ratio));

  const canvas = document.createElement('canvas');
  canvas.width = dstW;
  canvas.height = dstH;

  const ctx = canvas.getContext('2d');
  if (!ctx) return file;

  // 고품질 스케일링
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, 0, 0, dstW, dstH);

  const keepPng = file.type === 'image/png';
  const outType = keepPng ? 'image/png' : 'image/jpeg';

  const blob = await new Promise<Blob | null>((resolve) => {
    canvas.toBlob(
      (b) => resolve(b),
      outType,
      keepPng ? undefined : jpegQuality
    );
  });

  if (!blob) return file;

  const baseName = file.name.replace(/\.[^/.]+$/, '');
  const ext = outType === 'image/png' ? 'png' : 'jpg';
  const newName = `${baseName}.${ext}`;

  return new File([blob], newName, {
    type: outType,
    lastModified: Date.now(),
  });
};


/**
 * data URL(base64) -> File 변환
 * (게시물 첨부를 Storage에 업로드하기 위함)
 */
const dataUrlToFile = async (dataUrl: string, filename: string, mime: string): Promise<File> => {
  const res = await fetch(dataUrl);
  const blob = await res.blob();
  return new File([blob], filename, { type: mime || blob.type || 'application/octet-stream', lastModified: Date.now() });
};

/**
 * 게시물 첨부(특히 사진)를 Supabase Storage(site-assets)에 업로드하고 public URL을 반환합니다.
 * - 기본 폴더: posts/<postId>/
 * - 업로드 전에 리사이즈/압축(resizeImageBeforeUpload) 적용
 */
export const uploadPostAttachment = async (
  postId: string,
  att: { name: string; data: string; type: string }
): Promise<{ name: string; data: string; type: string; isUrl: boolean; storagePath: string; size?: number }> => {
  if (!supabase) throw new Error('Supabase is not enabled');

  // 이미 URL 형태면 그대로 반환
  if (typeof att.data === 'string' && (att.data.startsWith('http://') || att.data.startsWith('https://'))) {
    return { ...att, isUrl: true, storagePath: '', size: undefined };
  }

  // data URL만 업로드 대상으로 처리
  if (!att.data?.startsWith('data:')) {
    return { ...att, isUrl: false, storagePath: '', size: undefined };
  }

  const rawFile = await dataUrlToFile(att.data, att.name || `file-${Date.now()}`, att.type);

  // ✅ 업로드 전에 리사이즈/압축
  const processedFile = await resizeImageBeforeUpload(rawFile, {
    // 배차표(사진 위주) 최적화: 너무 큰 사진이면 줄임
    maxWidth: 1600,
    maxHeight: 1600,
    jpegQuality: 0.75,
    preserveTallImages: true,
  });

  const ext = processedFile.name.split('.').pop() || 'bin';
  const safeName = `${Date.now()}_${Math.random().toString(16).slice(2)}.${ext}`;
  const storagePath = `posts/${postId}/${safeName}`;

  const { error: uploadError } = await supabase.storage
    .from('site-assets')
    .upload(storagePath, processedFile, { upsert: true, contentType: processedFile.type });

  if (uploadError) throw uploadError;

  const { data } = supabase.storage.from('site-assets').getPublicUrl(storagePath);

  return {
    name: att.name,
    data: data.publicUrl,
    type: processedFile.type,
    isUrl: true,
    storagePath,
    size: processedFile.size,
  };
};


export const uploadSiteImage = async (file: File, pathPrefix: string): Promise<string> => {
  if (!supabase) throw new Error('Supabase is not enabled');

  // ✅ 추천 1순위: 업로드 전에 클라이언트에서 리사이즈/압축
  const processedFile = await resizeImageBeforeUpload(file);

  const ext = processedFile.name.split('.').pop() || 'png';
  const safeName = `${Date.now()}_${Math.random().toString(16).slice(2)}.${ext}`;
  const path = `${pathPrefix}/${safeName}`;

  const { error: uploadError } = await supabase.storage
    .from('site-assets')
    .upload(path, processedFile, { upsert: true, contentType: processedFile.type });

  if (uploadError) throw uploadError;

  const { data } = supabase.storage.from('site-assets').getPublicUrl(path);
  return data.publicUrl;
};
