import { useEffect, useMemo, useRef, useState } from 'react';
import type { ReactElement, ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useChatMessages, useRun, useRunEvents, formatClock, type ChatMessage, type RunEvent } from '../../api/run.ts';
import { api } from '../../api/client.ts';
import { Markdown } from '../../components/Markdown.tsx';
import { useRunStream } from '../../hooks/useRunStream.ts';
import { useStreamingPreview, useStreamingText } from '../../store/stream.ts';
import { ApprovalHost, HitlHost, type PendingHitl, type RunApproval } from './Hosts.tsx';
import { useReport } from '../../api/report.ts';
import { FinalReport } from '../report/FinalReport.tsx';
import { useUiStore } from '../../store/ui.ts';

const MILESTONES = new Set([
  'jd.analyzed', 'fetch.completed', 'hitl.question', 'hitl.answered', 'escalate.human',
  'run.failed', 'report.generated', 'report.exported',
]);

/** 纯文本对话会话：没有简历、没有流水线，界面按对话处理。 */
const WORKSPACE_CHAT_SEED = 'workspace-chat';

const AGENT_NAMES: Record<string, string> = {
  coordinator: '伯乐', profiler: '画像师', fetcher: '探马', parser: '录事',
  assessor: '相马官', auditor: '监军', advisor: '谋士',
};

function agentName(actor: string | undefined): string {
  const key = String(actor ?? '').split('#')[0];
  return AGENT_NAMES[key] ?? key ?? '系统';
}

function payloadOf(event: RunEvent): Record<string, unknown> {
  return event.payload ?? {};
}

/** 事件行文案：只覆盖对话里真正会显示的节点；完整 44 条映射留给抽屉（F3）。 */
/** 事件摘要：只取对读者有意义的字段，绝不把整段 JSON 丢到界面上。 */
const SUMMARY_KEYS = ['label', 'agentSlot', 'agentVersion', 'tier', 'phase', 'totalScore', 'conclusion', 'verdict', 'loopCount', 'supported', 'failed', 'fixes', 'errors', 'error', 'reason', 'provider', 'model'];

function firstOf(payload: Record<string, unknown>, keys: string[]): string {
  for (const key of keys) {
    const value = payload[key];
    if (value === undefined || value === null || value === '') continue;
    if (Array.isArray(value)) return `${key}=${value.length} 项`;
    if (typeof value === 'object') continue;
    return `${key}=${String(value).slice(0, 60)}`;
  }
  return '';
}

function describeSlot(payload: Record<string, unknown>): string {
  const parts = [payload.label, payload.agentSlot, payload.agentVersion].filter(Boolean).map((item) => String(item));
  return parts.join(' · ');
}

function describeScore(payload: Record<string, unknown>): string {
  const score = payload.totalScore ?? payload.score;
  const conclusion = payload.conclusion ?? payload.verdict;
  const parts: string[] = [];
  if (score !== undefined) parts.push(`${String(score)} 分`);
  if (conclusion !== undefined) parts.push(String(conclusion));
  return parts.join(' · ');
}

function describeVerdict(payload: Record<string, unknown>): string {
  const verdict = payload.verdict ?? payload.conclusion;
  const supported = payload.supported;
  const failed = payload.failed;
  const parts: string[] = [];
  if (verdict !== undefined) parts.push(String(verdict));
  if (supported !== undefined) parts.push(`证据 ${String(supported)}`);
  if (failed !== undefined) parts.push(`缺失 ${String(failed)}`);
  return parts.join(' · ');
}

/** 兜底：最多三个标量字段，拼成 k=v，读不出来就不显示细节。 */
function describePayload(payload: Record<string, unknown>): string {
  const picks = SUMMARY_KEYS
    .filter((key) => {
      const value = payload[key];
      return value !== undefined && value !== null && value !== '' && typeof value !== 'object';
    })
    .slice(0, 3)
    .map((key) => `${key}=${String(payload[key]).slice(0, 40)}`);
  if (picks.length > 0) return picks.join(' · ');
  return firstOf(payload, ['count', 'total', 'items', 'files']);
}

function eventLine(event: RunEvent): { title: string; detail: string; agent: string } {
  const payload = payloadOf(event);
  const label = payload.label ? `${String(payload.label)} ` : '';
  const agent = agentName(event.actor);
  switch (event.type) {
    case 'run.created': return { title: '运行已创建', detail: `provider=${String(payload.provider ?? '')}`, agent };
    case 'jd.analyzed': return { title: `JD 已结构化：${String(payload.title ?? '')}`, detail: `${String(payload.dimensions ?? 0)} 个评分维度`, agent };
    case 'fetch.started': return { title: `开始接入 ${String(payload.files ?? '')} 份简历`, detail: '', agent };
    case 'fetch.completed': return { title: '简历接入完成', detail: `成功 ${String(payload.pulled ?? 0)} · 重复 ${String(payload.duplicates ?? 0)} · 失败 ${String(payload.failed ?? 0)}`, agent };
    case 'resume.fetched': return { title: `${label}接入成功`, detail: `${String(payload.filename ?? '')} · ${String(payload.format ?? '')} · ${String(payload.chars ?? '')} 字符`, agent };
    case 'hitl.question': return { title: '需要你确认', detail: String(payload.question ?? ''), agent };
    case 'hitl.answered': return { title: '你的回答', detail: String(payload.answer ?? ''), agent };
    case 'escalate.human': return { title: `${label}转人工`, detail: String(payload.reason ?? ''), agent };
    case 'report.generated': return { title: '报告已生成', detail: '', agent };
    case 'report.exported': return { title: '终稿文件已导出', detail: (Array.isArray(payload.formats) ? payload.formats : []).join(' · '), agent };
    case 'run.completed': return { title: '运行完成', detail: '', agent };
    case 'run.failed': return { title: '运行失败', detail: String(payload.error ?? ''), agent };
      // 常见 Agent 事件：把 payload 里最有信息量的字段挑出来
      case 'agent.team.bound': return { title: '团队已绑定', detail: `${String(payload.teamKey ?? '')}${payload.bindings ? ` · ${Object.keys(payload.bindings as Record<string, unknown>).length} 个槽位` : ''}`, agent };
      case 'profiler.started':
      case 'parser.started':
      case 'assessor.started':
      case 'auditor.started':
      case 'worker.started':
      case 'eval.started': return { title: `${label}开始执行`, detail: describeSlot(payload), agent };
      case 'eval.committed': return { title: `${label}评分完成`, detail: describeScore(payload), agent };
      case 'eval.failed': return { title: `${label}评分失败`, detail: String(payload.errors ?? payload.error ?? ''), agent };
      case 'review.verdict': return { title: '核查结论', detail: describeVerdict(payload), agent };
      case 'review.started': return { title: '开始核查', detail: String(payload.label ?? ''), agent };
      case 'selfloop.revise': return { title: '发起重新评分', detail: String(payload.label ?? ''), agent };
      case 'worker.reused': return { title: '复用已有结果', detail: describeSlot(payload), agent };
      default: return { title: event.type, detail: describePayload(payload), agent };
  }
}

function Message({ kind, name, time, children }: {
  kind: 'user' | 'assistant' | 'tool';
  name: string;
  time: string;
  children: ReactNode;
}): ReactElement {
  const avatar = kind === 'user' ? '你' : kind === 'assistant' ? '伯' : '⚙';
  return (
    <div className={`msg ${kind}`}>
      <div className="msg-avatar">{avatar}</div>
      <div className="msg-body">
        <div className="msg-head"><span className="msg-name">{name}</span><span className="msg-time">{time}</span></div>
        {children}
      </div>
    </div>
  );
}

function ChatMessageRow({ message, jobId }: { message: ChatMessage; jobId: string }): ReactElement {
  const isUser = message.role === 'user';
  const attachments = Array.isArray(message.attachments) ? message.attachments : [];
  return (
    <Message kind={isUser ? 'user' : 'assistant'} name={isUser ? 'HR' : '伯乐'} time={formatClock(message.created_ts)}>
      <div className="msg-text chat-markdown"><Markdown source={message.content ?? ''} /></div>
      {attachments.length > 0 ? (
        <div className="msg-attachments">
          {attachments.map((attachment) => (
            <span className="chat-attachment" key={attachment.name}><span className="name">{attachment.name}</span></span>
          ))}
        </div>
      ) : null}
      {Array.isArray(message.files) && message.files.length > 0 ? <FileCards files={message.files} jobId={jobId} /> : null}
    </Message>
  );
}

function FileCards({ files, jobId }: { files: string[]; jobId: string }): ReactElement {
  const openPreview = useUiStore((state) => state.openPreview);
  return (
    <div className="file-grid">
      {files.map((file) => {
        const name = file.split(/[\\/]/).pop() ?? file;
        const isPdf = /\.pdf$/i.test(name);
        return (
          <div className="file-card" data-preview-file={name} role="button" tabIndex={0} title={`预览 ${name}`} key={name} onClick={() => openPreview(name)}>
            <span className={`file-icon ${isPdf ? 'pdf' : 'word'}`}>{isPdf ? 'PDF' : 'W'}</span>
            <span className="file-meta">
              <span className="file-name">{name}</span>
              <span className="file-desc">{isPdf ? '只读文件，适合分发与归档' : '可编辑文档，适合修改与签字'}</span>
            </span>
            <a className="file-download" href={`/api/run/${encodeURIComponent(jobId)}/files/${encodeURIComponent(name)}`} download title={`下载 ${name}`}>↓</a>
          </div>
        );
      })}
    </div>
  );
}

/**
 * 对话流：复刻 app.js 的 renderChat——需求气泡、里程碑消息、执行轨迹折叠组、历史消息。
 * HITL / 审批 / 流式输出在后续步骤接入。
 */
export function ChatView({ jobId, hidden }: { jobId: string; hidden: boolean }): ReactElement {
  const { data: runData } = useRun(jobId);
  const { data: events = [] } = useRunEvents(jobId);
  const { data: messages = [] } = useChatMessages(jobId);
  const snapshot = runData?.snapshot ?? {};
  const run = runData?.run ?? {};
  const job = snapshot.job ?? {};
  const queryClient = useQueryClient();
  const focusCandidate = useUiStore((state) => state.focusCandidate);
  const chatOnly = job.seed === WORKSPACE_CHAT_SEED;
  // 等 run 数据回来再决定：对话会话不请求报告，避免打开会话就 404。
  const { data: report } = useReport(jobId, Boolean(runData) && !chatOnly);
  // 对话会话没有运行态和报告：不连 SSE（只会 404 重连），也不请求报告（只会 404）。
  useRunStream(jobId, queryClient, Boolean(runData) && !chatOnly);
  const streamingText = useStreamingText();
  const streamingPreview = useStreamingPreview();
  const [draft, setDraft] = useState('');
  const [chatUploads, setChatUploads] = useState<{ id: string; filename: string; status: 'uploading' | 'uploaded' | 'error'; uploadId: string }[]>([]);
  const chatFileInput = useRef<HTMLInputElement>(null);
  const [sending, setSending] = useState(false);
  const [notice, setNotice] = useState('');
  const [pending, setPending] = useState<{ text: string; attachments: string[]; startedAt: number } | null>(null);
  const [waitSeconds, setWaitSeconds] = useState(0);
  const inputRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

  const pendingHitl = (run as { pendingHitl?: PendingHitl | null }).pendingHitl ?? null;
  const approvals = ((run as { approvals?: RunApproval[] }).approvals) ?? [];
  const executionMode = (run as { executionMode?: string }).executionMode;

  const refreshRun = async (): Promise<void> => {
    await queryClient.invalidateQueries({ queryKey: ['run', jobId] });
    await queryClient.invalidateQueries({ queryKey: ['events', jobId] });
    await queryClient.invalidateQueries({ queryKey: ['chat', jobId] });
  };

  const answerHitl = async (answer: string): Promise<void> => {
    if (sending || !answer) return;
    setSending(true);
    try {
      await api(`/api/run/${encodeURIComponent(jobId)}/hitl`, {
        method: 'POST',
        body: JSON.stringify({ answer, actor: 'HR(web)' }),
      });
      await refreshRun();
    } finally {
      setSending(false);
    }
  };

  const decideApproval = async (approvalId: string, decision: 'approve' | 'reject'): Promise<void> => {
    if (sending) return;
    setSending(true);
    try {
      const data = await api<{ resumeRequired?: boolean }>(
        `/api/run/${encodeURIComponent(jobId)}/approvals/${encodeURIComponent(approvalId)}`,
        { method: 'POST', body: JSON.stringify({ decision }) },
      );
      if (data.resumeRequired) {
        await api(`/api/run/${encodeURIComponent(jobId)}/resume`, { method: 'POST' });
      }
      await refreshRun();
    } finally {
      setSending(false);
    }
  };

  /** 追加附件：先上传到 /api/uploads，成功后把 uploadId 随聊天一起提交。 */
  const uploadChatFiles = async (files: FileList): Promise<void> => {
    for (const file of Array.from(files).slice(0, 5)) {
      if (file.size > 25 * 1024 * 1024) {
        setNotice(`${file.name} 超过 25MB`);
        continue;
      }
      const localId = `chat_${Date.now()}_${Math.random().toString(16).slice(2, 8)}`;
      setChatUploads((list) => [...list, { id: localId, filename: file.name, status: 'uploading', uploadId: '' }]);
      try {
        const contentBase64 = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onerror = () => reject(new Error('读取文件失败'));
          reader.onload = () => {
            const result = String(reader.result ?? '');
            resolve(result.slice(result.indexOf(',') + 1));
          };
          reader.readAsDataURL(file);
        });
        const data = await api<{ upload: { uploadId: string } }>('/api/uploads', {
          method: 'POST',
          body: JSON.stringify({ filename: file.name, contentBase64 }),
        });
        setChatUploads((list) => list.map((item) => (item.id === localId ? { ...item, status: 'uploaded', uploadId: data.upload.uploadId } : item)));
      } catch (error) {
        setChatUploads((list) => list.map((item) => (item.id === localId ? { ...item, status: 'error' } : item)));
        setNotice(`${file.name} 上传失败：${error instanceof Error ? error.message : String(error)}`);
      }
    }
    inputRef.current?.focus();
  };

  const send = async (override?: string): Promise<void> => {
    const content = (override ?? inputRef.current?.innerText ?? '').replace(/\u00a0/g, ' ').trim();
    if (sending) { setNotice('伯乐正在回复，请稍候再发送'); return; }
    const el = inputRef.current;
    const ready = chatUploads.filter((item) => item.status === 'uploaded' && item.uploadId);
    if (chatUploads.some((item) => item.status === 'uploading')) { setNotice('附件还在上传，请稍候'); return; }
    if (!content && ready.length === 0) { setNotice('请输入内容或添加附件'); el?.focus(); return; }
    if (!pendingHitl && ['running', 'pausing'].includes(String(run.status ?? ''))) {
      setNotice('筛选仍在运行，请先暂停后再对话');
      return;
    }
    setSending(true);
    setNotice('');
    setPending({ text: content || '请查看附件。', attachments: ready.map((item) => item.filename), startedAt: Date.now() });
    // 先清空输入框，失败时按需回填，避免看起来“点了没反应”。
    if (el) el.innerText = '';
    setDraft('');
    try {
      if (pendingHitl) {
        await api(`/api/run/${encodeURIComponent(jobId)}/hitl`, {
          method: 'POST',
          body: JSON.stringify({ answer: content, actor: 'HR(web)' }),
        });
      } else {
        await api(`/api/run/${encodeURIComponent(jobId)}/chat`, {
          method: 'POST',
          body: JSON.stringify({ message: content, uploadIds: ready.map((item) => item.uploadId) }),
        });
      }
      setChatUploads([]);
      await refreshRun();
      setPending(null);
    } catch (error) {
      setPending(null);
      if (el && !el.innerText.trim() && content) el.innerText = content;
      setNotice(`发送失败：${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setSending(false);
      inputRef.current?.focus();
    }
  };

  const sendRef = useRef(send);
  sendRef.current = send;
  const uploadsRef = useRef(chatUploads);
  uploadsRef.current = chatUploads;

  // 首页用纯文本建好会话后，首条消息交给这里发送：走同一套等待气泡、失败回填和刷新。
  const autoSentFor = useRef('');
  useEffect(() => {
    if (hidden || autoSentFor.current === jobId) return;
    const text = useUiStore.getState().takePendingComposer(jobId);
    if (!text) return;
    autoSentFor.current = jobId;
    void sendRef.current(text);
  }, [hidden, jobId]);

  // 焦点不在输入框时（例如点过聊天区或发送按钮），回车也能发送。
  useEffect(() => {
    if (hidden) return;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Enter' || event.shiftKey || event.repeat) return;
      if (event.isComposing || event.keyCode === 229) return;
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest('#reply-input')) return;
      if (target?.closest('input, textarea, select, button, a, [contenteditable="true"]')) return;
      if (document.querySelector('.modal:not(.hidden), dialog[open]')) return;
      const text = (inputRef.current?.innerText ?? '').trim();
      if (!text && uploadsRef.current.every((item) => item.status !== 'uploaded')) return;
      event.preventDefault();
      void sendRef.current();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [hidden]);

  // 等待模型回复时显示计时，避免“没反应”的感觉。
  useEffect(() => {
    if (!pending) { setWaitSeconds(0); return; }
    const timer = window.setInterval(() => {
      setWaitSeconds(Math.floor((Date.now() - pending.startedAt) / 1000));
    }, 500);
    return () => window.clearInterval(timer);
  }, [pending]);

  // 新消息/等待气泡出现时保持滚动到底部。
  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages.length, events.length, report, pending]);

  const body = useMemo(() => {
    const parts: ReactElement[] = [];
    const fileNames = [...new Set(events
      .filter((event) => event.type === 'resume.fetched' || event.type === 'resume.fetch_failed')
      .map((event) => payloadOf(event).filename)
      .filter((name): name is string => typeof name === 'string' && name.length > 0))];

    if (job.seed !== WORKSPACE_CHAT_SEED) {
      parts.push(
        <Message key="requirements" kind="user" name="HR" time={formatClock(job.created_ts)}>
          <div className="msg-text">{job.requirements ?? ''}</div>
          {fileNames.length > 0 ? (
            <div className="attach-chips">
              {fileNames.map((name) => <span className="chip" key={name}><span className="name">{name}</span></span>)}
            </div>
          ) : null}
        </Message>,
      );
    }

    let toolGroup: RunEvent[] = [];
    const flushTools = (): void => {
      if (toolGroup.length === 0) return;
      parts.push(
        <Message key={`tools-${toolGroup[0].seq ?? parts.length}`} kind="tool" name="执行轨迹" time="">
          <details className="msg-tools" open={run.status === 'running'}>
            <summary>工具调用 · {toolGroup.length} 条</summary>
            {toolGroup.map((event, index) => {
              const line = eventLine(event);
              return (
                <div className="tool-row" key={`${event.seq ?? index}`}>
                  <span className="tool-agent">{line.agent}</span>
                  <span className="tool-title">{line.title}{line.detail ? `：${line.detail}` : ''}</span>
                  <span className="tool-time">{formatClock(event.ts)}</span>
                </div>
              );
            })}
          </details>
        </Message>,
      );
      toolGroup = [];
    };

    for (const event of events) {
      if (event.type.startsWith('workflow.')) continue;
      if (!MILESTONES.has(event.type)) {
        toolGroup.push(event);
        continue;
      }
      flushTools();
      const payload = payloadOf(event);
      const time = formatClock(event.ts);
      if (event.type === 'jd.analyzed') {
        parts.push(
          <Message key={`jd-${event.seq ?? parts.length}`} kind="assistant" name="画像师" time={time}>
            <div className="msg-text">
              岗位已结构化：<strong>{String(payload.title ?? '')}</strong>。{String(payload.dimensions ?? 0)} 个评分维度，已剥离 {String(payload.removedProtected ?? 0)} 项受保护条件。
            </div>
          </Message>,
        );
      } else if (event.type === 'fetch.completed') {
        parts.push(
          <Message key={`fetch-${event.seq ?? parts.length}`} kind="assistant" name="探马" time={time}>
            <div className="msg-text">简历接入完成：成功 {String(payload.pulled ?? 0)} 份，重复 {String(payload.duplicates ?? 0)} 份，失败 {String(payload.failed ?? 0)} 份。</div>
          </Message>,
        );
      } else if (event.type === 'hitl.question') {
        parts.push(
          <Message key={`hitl-${event.seq ?? parts.length}`} kind="assistant" name="伯乐" time={time}>
            <div className="msg-text">{String(payload.question ?? '')}</div>
          </Message>,
        );
      } else if (event.type === 'hitl.answered') {
        parts.push(
          <Message key={`answer-${event.seq ?? parts.length}`} kind="user" name="HR" time={time}>
            <div className="msg-text">{String(payload.answer ?? '')}</div>
          </Message>,
        );
      } else if (event.type === 'escalate.human') {
        parts.push(
          <Message key={`escalate-${event.seq ?? parts.length}`} kind="assistant" name="监军" time={time}>
            <div className="msg-text"><strong>{String(payload.label ?? '')}</strong> 已转人工：{String(payload.reason ?? '')}</div>
          </Message>,
        );
      } else if (event.type === 'run.failed') {
        parts.push(
          <Message key={`failed-${event.seq ?? parts.length}`} kind="assistant" name="伯乐" time={time}>
            <div className="msg-text">运行失败：{String(payload.error ?? '')}</div>
          </Message>,
        );
      } else if (event.type === 'report.exported') {
        const files = Array.isArray(payload.files) ? payload.files.filter((item): item is string => typeof item === 'string') : [];
        const summary = String(payload.summary ?? '').trim();
        const text = summary || (files.length > 0 ? '终稿已生成，已按对话需求导出以下文件。' : '本次没有导出文件。');
        parts.push(
          <Message key={`exported-${event.seq ?? parts.length}`} kind="assistant" name="伯乐" time={time}>
            <div className="msg-text">{text}</div>
            {files.length > 0 ? <FileCards files={files} jobId={jobId} /> : null}
          </Message>,
        );
      } else {
        toolGroup.push(event);
      }
    }
    flushTools();

    // 报告属于筛选结果，应该在历史消息之前；追问消息永远排在后面，避免每次追问后
    // 候选人结论卡片又“顶”到最下面。
    if (report) {
      const counts = (snapshot as { resumeCounts?: Record<string, number> }).resumeCounts ?? {};
      const unfinished = ['queued', 'parsing', 'parsed', 'evaluating', 'evaluated', 'verifying']
        .reduce((total, key) => total + (counts[key] ?? 0), 0);
      parts.push(
        <FinalReport
          key="final-report"
          report={report}
          runStatus={run.status}
          unfinished={unfinished}
          onOpenCandidate={focusCandidate}
        />,
      );
    }

    for (const message of messages) {
      parts.push(<ChatMessageRow key={`chat-${message.created_ts}-${parts.length}`} message={message} jobId={jobId} />);
    }
    return parts;
  }, [events, job, jobId, messages, report, run.status, snapshot]);

  return (
    <section id="chat-view" className={`chat-view${hidden ? ' hidden' : ''}`}>
      <div id="chat-scroll" className="chat-scroll" ref={scrollRef}>
        {body}
        {pending ? (
          <>
            <Message kind="user" name="HR" time={formatClock(pending.startedAt)}>
              <div className="msg-text">{pending.text}</div>
              {pending.attachments.length > 0 ? (
                <div className="msg-attachments">
                  {pending.attachments.map((name) => (
                    <span className="chat-attachment" key={name}><span className="name">{name}</span></span>
                  ))}
                </div>
              ) : null}
            </Message>
            <Message kind="assistant" name="伯乐" time="">
              <div className="msg-text muted">正在思考{waitSeconds > 0 ? ` · 已等待 ${waitSeconds}s` : '…'}</div>
            </Message>
          </>
        ) : null}
      </div>
      <div id="stream-host" className="stream-host">
        {streamingPreview || streamingText ? (
          <div className="stream-card">
            <div className="stream-head">
              <span className="stream-agent">{streamingPreview?.title || '伯乐'}</span>
              <span className="spacer" />
              <span className="muted">生成中</span>
            </div>
            <div className="stream-preview">
              {streamingPreview?.lines?.length ? (
                streamingPreview.lines.map((line, index) => (
                  <div className="stream-line" key={`${line.label}-${index}`}>
                    <span className="sl-label">{line.label}</span>
                    <span className={`sl-value ${line.tone ?? ''}`}>{line.value}</span>
                  </div>
                ))
              ) : (
                <div className="stream-line">
                  <span className="sl-label">状态</span>
                  <span className="sl-value muted">正在生成…</span>
                </div>
              )}
            </div>
          </div>
        ) : null}
      </div>
      <HitlHost pending={pendingHitl} busy={sending} onAnswer={(answer) => { void answerHitl(answer); }} />
      <ApprovalHost approvals={approvals} executionMode={executionMode} busy={sending} onDecide={(id, decision) => { void decideApproval(id, decision); }} />
      <div className="composer-wrap dsh-composer">
        <div className={`dsh-composer-notice${notice ? '' : ' hidden'}`} id="reply-hint">{notice}</div>
        <div className="dsh-composer-card">
          <div id="chat-attachments" className="dsh-composer-attachments">
            {chatUploads.map((item) => (
              <span className={`chat-attachment ${item.status}`} key={item.id}>
                <span className="name">{item.filename}</span>
                <button
                  type="button"
                  aria-label={`移除 ${item.filename}`}
                  onClick={() => setChatUploads((list) => list.filter((entry) => entry.id !== item.id))}
                >
                  ✕
                </button>
              </span>
            ))}
          </div>
          <div className="dsh-composer-scroll">
            <div className="dsh-composer-grow">
              <div
                id="reply-input"
                ref={inputRef}
                onInput={(event) => {
                  setDraft(event.currentTarget.innerText);
                  if (notice) setNotice('');
                }}
                onKeyDown={(event) => {
                  if (event.key !== 'Enter' || event.shiftKey) return;
                  // 中文输入法组合态的回车用于选词，不能被当成发送。
                  if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
                  event.preventDefault();
                  void send();
                }}
                className="dsh-composer-input"
                contentEditable
                role="textbox"
                aria-multiline="true"
                spellCheck
                data-placeholder={chatOnly ? '继续问我，或直接描述招聘需求…' : '回答 HITL 问题，或点击上方选项…'}
              />
            </div>
          </div>
          <div className="dsh-composer-row">
            <div className="dsh-composer-tools">
              <button
                className="dsh-composer-add"
                id="chat-attach-btn"
                type="button"
                title="添加图片、PDF、Word、Markdown 文件"
                aria-label="添加附件"
                onClick={() => chatFileInput.current?.click()}
              >
                <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
                  <path d="M8 3.25v9.5M3.25 8h9.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
                </svg>
              </button>
              <input
                ref={chatFileInput}
                type="file"
                multiple
                hidden
                id="chat-file-input"
                onChange={(event) => {
                  const files = event.target.files;
                  if (files && files.length > 0) void uploadChatFiles(files);
                  event.target.value = '';
                }}
              />
            </div>
            <div className="dsh-composer-trailing">
              <span className="dsh-composer-model" id="reply-model" />
              <button
                className={`dsh-composer-primary${sending ? ' is-sending' : ''}`}
                id="reply-send"
                aria-label="发送"
                title={sending ? '伯乐正在回复' : '发送'}
                disabled={sending || (draft.trim().length === 0 && chatUploads.every((item) => item.status !== 'uploaded'))}
                onMouseDown={(event) => { event.preventDefault(); }}
                onClick={() => { void send(); }}
              >
                <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
                  <path d="M8.3125 0.980183C8.66767 1.0531 8.97902 1.20418 9.2627 1.43233C9.48724 1.61297 9.73029 1.85793 9.97949 2.10714L14.707 6.83468L13.293 8.24874L9 3.95577V15.0417H7V3.95577L2.70703 8.24874L1.29297 6.83468L6.02051 2.10714C6.26971 1.85793 6.51277 1.61297 6.7373 1.43233C6.97662 1.23986 7.28445 1.04402 7.6875 0.980183C7.8973 0.947006 8.1031 0.95516 8.3125 0.980183Z" fill="currentColor" />
                </svg>
              </button>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
