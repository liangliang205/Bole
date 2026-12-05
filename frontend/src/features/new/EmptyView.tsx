import { useRef, useState } from 'react';
import type { ChangeEvent, ReactElement } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { api } from '../../api/client.ts';
import { probeMailStatus } from '../../api/mail.ts';
import { useUiStore } from '../../store/ui.ts';
import type { MailSource } from '../../store/ui.ts';

const MODE_LABEL: Record<string, string> = { default: '默认模式', strict: '严格模式' };
const MAIL_SOURCE_LABEL: Record<MailSource, string> = { none: '未启用', mail: '已启用', ask: '对话' };
const MAX_FILE_BYTES = 25 * 1024 * 1024;

interface Attachment {
  id: string;
  filename: string;
  size: number;
  status: 'uploading' | 'uploaded' | 'error';
  uploadId: string;
}

function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('读取文件失败'));
    reader.onload = () => {
      const result = String(reader.result ?? '');
      resolve(result.slice(result.indexOf(',') + 1));
    };
    reader.readAsDataURL(file);
  });
}

/** 日期输入盒只给 YYYY-MM-DD，接口要带时区的 ISO 时间：按本机时区零点换算。 */
function localMidnightIso(date: string): string | undefined {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return undefined;
  const at = new Date(`${date}T00:00:00`);
  if (Number.isNaN(at.getTime())) return undefined;
  const offset = -at.getTimezoneOffset();
  const sign = offset >= 0 ? '+' : '-';
  const hh = String(Math.floor(Math.abs(offset) / 60)).padStart(2, '0');
  const mm = String(Math.abs(offset) % 60).padStart(2, '0');
  return `${date}T00:00:00${sign}${hh}:${mm}`;
}

/**
 * 新建会话页（hero + composer）。
 * 结构、id、类名与 index.html 的 #empty-view 一致；提交走旧实现的两条路径：
 * 与旧版一致：先 /api/uploads 上传简历，再 POST /api/run 起流水线；没有纯文本对话路径。
 */
export function EmptyView({ hidden = false }: { hidden?: boolean }): ReactElement {
  const [modeOpen, setModeOpen] = useState(false);
  const [mode, setMode] = useState<'default' | 'strict'>('default');
  const [mailOpen, setMailOpen] = useState(false);
  const [requirements, setRequirements] = useState('');
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [hint, setHint] = useState('');
  const [hintError, setHintError] = useState(false);
  const [busy, setBusy] = useState(false);
  const [mailChecking, setMailChecking] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const setActiveJob = useUiStore((state) => state.setActiveJob);
  const setPendingComposer = useUiStore((state) => state.setPendingComposer);
  const mailSource = useUiStore((state) => state.mailSource);
  const setMailSource = useUiStore((state) => state.setMailSource);
  const mailboxRange = useUiStore((state) => state.mailboxRange);
  const mailboxProviderId = useUiStore((state) => state.mailboxProviderId);
  const queryClient = useQueryClient();
  // 默认团队 / 默认评分标准在「设置」里维护，这里只读取
  const teamKey = useUiStore((state) => state.defaultTeamKey);
  const policyVersionId = useUiStore((state) => state.defaultPolicyVersionId);

  const showHint = (message: string, isError = false): void => {
    setHint(message);
    setHintError(isError);
  };

  /**
   * 切换「从招聘邮箱收取」。再点一次 = 取消，回到只用上传简历。
   * 选之前先探一次连接：没连上就不让你白跑一个注定失败的会话。
   */
  const chooseMailSource = async (): Promise<void> => {
    if (mailSource === 'mail') {
      setMailSource('none');
      setMailOpen(false);
      showHint('');
      return;
    }
    setMailChecking(true);
    showHint('正在检查邮箱连接…');
    try {
      const probe = await probeMailStatus(mailboxProviderId || 'agently-mail');
      if (probe.state === 'ok') {
        setMailSource('mail');
        // 只改标签，不额外提示：已启用本身就是结果
        showHint('');
      } else if (probe.state === 'error') {
        showHint(`邮箱未连接：${probe.error ?? '请在侧栏「招聘邮箱」点「检查邮箱连接」'}（来源保持为「${MAIL_SOURCE_LABEL[mailSource]}」）`, true);
      } else {
        setMailSource('mail');
        showHint('暂时无法确认邮箱连接状态，已按邮箱来源设置；若发送后失败，去侧栏「招聘邮箱」点「检查邮箱连接」。', true);
      }
    } finally {
      setMailChecking(false);
      setMailOpen(false);
    }
  };

  const upload = async (files: FileList): Promise<void> => {
    // 加附件 = 想开始筛选，退出对话态
    if (mailSource === 'ask') setMailSource('none');
    for (const file of Array.from(files)) {
      if (file.size > MAX_FILE_BYTES) {
        showHint(`${file.name} 超过 25MB`, true);
        continue;
      }
      const id = `local_${Date.now()}_${Math.random().toString(16).slice(2, 8)}`;
      setAttachments((list) => [...list, { id, filename: file.name, size: file.size, status: 'uploading', uploadId: '' }]);
      try {
        const contentBase64 = await fileToBase64(file);
        const data = await api<{ upload: { uploadId: string } }>('/api/uploads', {
          method: 'POST',
          body: JSON.stringify({ filename: file.name, contentBase64 }),
        });
        setAttachments((list) => list.map((item) => (item.id === id ? { ...item, status: 'uploaded', uploadId: data.upload.uploadId } : item)));
      } catch (error) {
        setAttachments((list) => list.map((item) => (item.id === id ? { ...item, status: 'error' } : item)));
        showHint(`${file.name} 上传失败：${error instanceof Error ? error.message : String(error)}`, true);
      }
    }
  };

  const start = async (): Promise<void> => {
    const text = requirements.trim();
    const uploaded = attachments.filter((item) => item.status === 'uploaded');
    const useMailbox = mailSource === 'mail';
    const asking = mailSource === 'ask';
    if (!text) {
      showHint('请输入想咨询的内容或招聘需求', true);
      return;
    }
    if (attachments.some((item) => item.status !== 'uploaded')) {
      showHint('请等待简历上传完成，或移除上传失败的文件', true);
      return;
    }
    // 没启用邮箱、也没附件：不能空发，必须上传简历或改用邮箱
    if (!useMailbox && !asking && uploaded.length === 0) {
      showHint('请上传简历或选择从招聘邮箱收取', true);
      return;
    }
    // 只有「让伯乐处理招聘邮箱」进入的对话态允许纯文本发送
    if (asking && uploaded.length === 0) {
      if (text.length < 2) {
        showHint('请至少输入 2 个字符', true);
        return;
      }
      setBusy(true);
      showHint('正在创建对话…');
      try {
        const data = await api<{ jobId: string }>('/api/chat', {
          method: 'POST',
          body: JSON.stringify({ message: text }),
        });
        setRequirements('');
        setAttachments([]);
        // 对话态是一次性的：回到首页后仍要求上传简历或使用邮箱
        setMailSource('none');
        showHint('');
        setPendingComposer({ jobId: data.jobId, text });
        await queryClient.invalidateQueries({ queryKey: ['jobs'] });
        setActiveJob(data.jobId, { drawer: false });
      } catch (error) {
        showHint(`发送失败：${error instanceof Error ? error.message : String(error)}`, true);
      } finally {
        setBusy(false);
      }
      return;
    }
    if (text.length < 5) {
      showHint('请填写至少 5 个字符的招聘需求', true);
      return;
    }
    setBusy(true);
    showHint(useMailbox ? '正在创建会话，并从招聘邮箱收取简历…' : '正在创建会话并启动真实模型流水线…');
    try {
      const after = localMidnightIso(mailboxRange.after);
      const data = await api<{ jobId: string }>('/api/run', {
        method: 'POST',
        body: JSON.stringify({
          requirements: text,
          uploadIds: uploaded.map((item) => item.uploadId),
          executionMode: mode,
          agentTeamKey: teamKey || undefined,
          policyVersionId: policyVersionId || undefined,
          mailbox: useMailbox
            ? {
              ...(mailboxProviderId ? { providerId: mailboxProviderId } : {}),
              query: mailboxRange.query.trim(),
              ...(after ? { after } : {}),
              maxMessages: mailboxRange.maxMessages,
            }
            : undefined,
        }),
      });
      setRequirements('');
      setAttachments([]);
      showHint('');
      await queryClient.invalidateQueries({ queryKey: ['jobs'] });
      setActiveJob(data.jobId);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      showHint(
        useMailbox
          ? `启动失败：${message}（若邮箱未授权，打开侧栏「招聘邮箱」点「检查邮箱连接」）`
          : `启动失败：${message}`,
        true,
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <section id="empty-view" className={`empty-view${hidden ? ' hidden' : ''}`}>
      <div className="hero">
        <h1>今天想寻找什么样的人才？</h1>
        <p className="hero-copy">描述招聘需求，上传简历或从招聘邮箱收取后开始筛选。</p>
        <div className="new-composer dsh-composer">
          <div className="composer dsh-composer-card">
            <textarea
              id="new-requirements"
              rows={3}
              aria-label="招聘需求或消息"
              placeholder="描述招聘需求；上传简历或从招聘邮箱收取后开始筛选"
              value={requirements}
              onChange={(event: ChangeEvent<HTMLTextAreaElement>) => setRequirements(event.target.value)}
              onKeyDown={(event) => { if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); void start(); } }}
            />
            <div id="new-attachments" className="attachments">
              {attachments.map((item) => (
                <span className={`chat-attachment ${item.status}`} key={item.id}>
                  <span className="name">{item.filename}</span>
                  <button
                    type="button"
                    aria-label={`移除 ${item.filename}`}
                    onClick={() => setAttachments((list) => list.filter((entry) => entry.id !== item.id))}
                  >
                    ✕
                  </button>
                </span>
              ))}
            </div>
            <div className="dsh-composer-row">
              <div className="dsh-composer-tools">
                <button
                  className="dsh-composer-add"
                  id="attach-btn"
                  type="button"
                  title="添加简历 · PDF / DOCX / 图片 / TXT / HTML，单文件 ≤25MB"
                  aria-label="添加简历"
                  onClick={() => fileInput.current?.click()}
                >
                  <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
                    <path d="M8 3.25v9.5M3.25 8h9.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
                  </svg>
                </button>
                <input
                  ref={fileInput}
                  type="file"
                  multiple
                  hidden
                  id="file-input"
                  onChange={(event) => { const files = event.target.files; if (files && files.length > 0) void upload(files); event.target.value = ''; }}
                />
                <div className="mode-picker">
                  <input id="new-execution-mode" type="hidden" value={mode} readOnly />
                  <button
                    id="mode-trigger"
                    className="mode-trigger"
                    type="button"
                    aria-haspopup="menu"
                    aria-expanded={modeOpen}
                    aria-controls="mode-menu"
                    title="修改执行模式"
                    onClick={() => setModeOpen((open) => !open)}
                  >
                    <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
                      <path d="M8 1.5 13 3.5v4c0 3-5 6.5-5 6.5S3 10.5 3 7.5v-4Z" fill="none" stroke="currentColor" strokeWidth="1.2" />
                    </svg>
                    <span id="mode-label">{MODE_LABEL[mode]}</span>
                    <span className="mode-chevron" aria-hidden="true">⌃</span>
                  </button>
                  <div id="mode-menu" className={`mode-menu ${modeOpen ? '' : 'hidden'}`} role="menu" aria-label="执行模式">
                    <button type="button" role="menuitemradio" aria-checked={mode === 'default'} data-mode="default" onClick={() => { setMode('default'); setModeOpen(false); }}>
                      <span>默认模式<small>按流程自动执行</small></span><span className="mode-check" aria-hidden="true">✓</span>
                    </button>
                    <button type="button" role="menuitemradio" aria-checked={mode === 'strict'} data-mode="strict" onClick={() => { setMode('strict'); setModeOpen(false); }}>
                      <span>严格模式<small>计划、工具与发布需审批</small></span><span className="mode-check" aria-hidden="true">✓</span>
                    </button>
                  </div>
                </div>
                <div className="mode-picker mail-source-picker">
                  <button
                    className="mode-trigger"
                    id="new-mail-summary"
                    type="button"
                    aria-haspopup="menu"
                    aria-expanded={mailOpen}
                    aria-controls="mail-source-menu"
                    onClick={() => setMailOpen((open) => !open)}
                  >
                    <span aria-hidden="true">✉</span><span>招聘邮箱</span>
                    <span id="new-mail-source-state" className="mail-source-state">{mailChecking ? '检查中…' : MAIL_SOURCE_LABEL[mailSource]}</span>
                    <span aria-hidden="true">⌃</span>
                  </button>
                  <div id="mail-source-menu" className={`mode-menu ${mailOpen ? '' : 'hidden'}`} role="menu" aria-label="简历来源">
                    <button
                      type="button"
                      role="menuitemradio"
                      aria-checked={mailSource === 'mail'}
                      data-mail-source="mail"
                      disabled={mailChecking}
                      onClick={() => { void chooseMailSource(); }}
                    >
                      <span>{mailChecking ? '正在检查邮箱连接…' : '从招聘邮箱收取'}<small>按面板设置的关键词与日期取件</small></span>
                      <span className="mode-check" aria-hidden="true">✓</span>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      id="mail-source-settings"
                      aria-checked={mailSource === 'ask'}
                      onClick={() => {
                        setMailOpen(false);
                        // 这是「提问」动作而不是「筛选」动作：进入对话态，允许纯文本直接发送
                        setMailSource('ask');
                        setRequirements((text) => (text.trim()
                          ? text
                          : '请帮我接入招聘邮箱：说明需要准备什么、授权步骤，以及如何按岗位收取简历。'));
                        document.getElementById('new-requirements')?.focus();
                      }}
                    >
                      <span>让伯乐处理招聘邮箱<small>直接说明接入方式、时间范围和人才要求</small></span>
                      <span aria-hidden="true">›</span>
                    </button>
                  </div>
                </div>
              </div>
              <button
                className={`dsh-composer-primary${busy ? ' is-sending' : ''}`}
                id="new-start"
                title="发送"
                aria-label="发送"
                disabled={busy}
                onClick={() => { void start(); }}
              >
                <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
                  <path d="M8 13V3m-4 4 4-4 4 4" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </button>
            </div>
          </div>
        </div>
        <div id="new-hint" className={`hint ${hintError ? 'error' : ''}`}>{hint}</div>
      </div>
    </section>
  );
}
