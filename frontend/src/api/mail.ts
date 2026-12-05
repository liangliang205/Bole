import { api } from './client.ts';

export interface MailProbeResult {
  /** ok：连接可用；error：明确未连接/鉴权失败；unknown：超时或请求本身失败，无法判断。 */
  state: 'ok' | 'error' | 'unknown';
  email?: string;
  error?: string;
}

const CACHE_MS = 60_000;
const TIMEOUT_MS = 15_000;
const cache = new Map<string, { at: number; result: MailProbeResult }>();

/**
 * 探一次邮箱连接状态（会拉起 CLI，因此结果缓存 60 秒）。
 * 未授权时服务端返回 ok:false，api() 会抛错，这里转成 error 而不是让调用方崩掉。
 */
export async function probeMailStatus(providerId: string, force = false): Promise<MailProbeResult> {
  const id = providerId || 'agently-mail';
  const hit = cache.get(id);
  if (!force && hit && Date.now() - hit.at < CACHE_MS) return hit.result;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  let result: MailProbeResult;
  try {
    const data = await api<{ ok?: boolean; email?: string; mailbox?: string; error?: string }>(
      `/api/mail/status?providerId=${encodeURIComponent(id)}`,
      { signal: controller.signal },
    );
    result = data.ok === false
      ? { state: 'error', error: data.error ?? '邮箱未授权' }
      : { state: 'ok', email: data.email ?? data.mailbox };
  } catch (error) {
    const aborted = error instanceof Error && error.name === 'AbortError';
    const message = error instanceof Error ? error.message : String(error);
    // 超时、网络中断都不能当作“未连接”，否则会把已授权的用户误拦在门外
    result = aborted || /Failed to fetch|网络|NetworkError/i.test(message)
      ? { state: 'unknown', error: message }
      : { state: 'error', error: message };
  } finally {
    clearTimeout(timer);
  }
  cache.set(id, { at: Date.now(), result });
  return result;
}

/** 面板里手动点「检查邮箱连接」后调用，保证下次点选邮箱时用的是新结果。 */
export function invalidateMailProbe(providerId?: string): void {
  if (providerId) cache.delete(providerId);
  else cache.clear();
}

/** 面板已经查过连接时，把结果写进缓存，首页点选邮箱就不必再拉一次 CLI。 */
export function rememberMailProbe(providerId: string, result: MailProbeResult): void {
  cache.set(providerId || 'agently-mail', { at: Date.now(), result });
}
