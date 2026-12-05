import { create } from 'zustand';
import { applyTheme, currentTheme, type Theme } from '../theme.ts';

/**
 * 新筛选的简历来源。默认 none 就是「只用上传简历」，因此不再单列一个选项。
 * none = 未启用邮箱（上传简历起筛选，必须有附件）
 * mail = 从招聘邮箱收取
 * ask = 对话提问：由「让伯乐处理招聘邮箱」进入，允许纯文本直接发送
 */
export type MailSource = 'none' | 'mail' | 'ask';
/** 邮箱收取范围，与 mailboxQuerySchema 对齐（after 为本地日期 YYYY-MM-DD）。 */
export interface MailboxRange {
  query: string;
  after: string;
  maxMessages: number;
}

interface UiState {
  activeJobId: string;
  showArchived: boolean;
  search: string;
  theme: Theme;
  mailSource: MailSource;
  mailboxRange: MailboxRange;
  mailboxProviderId: string;
  setMailSource: (source: MailSource) => void;
  setMailboxRange: (patch: Partial<MailboxRange>) => void;
  setMailboxProviderId: (id: string) => void;
  drawerOpen: boolean;
  drawerTab: string;
  mailboxOpen: boolean;
  knowledgeOpen: boolean;
  previewName: string;
  candidateFocus: string;
  /** 新筛选默认团队 / 默认评分标准（与旧版一致，存在本地） */
  defaultTeamKey: string;
  defaultPolicyVersionId: string;
  setDefaultTeamKey: (key: string) => void;
  setDefaultPolicyVersionId: (id: string) => void;
  helpOpen: boolean;
  settingsOpen: boolean;
  settingsTab: string;
  setActiveJob: (jobId: string, options?: { drawer?: boolean }) => void;
  /** 纯文本对话：首页建好会话后，把首条消息交给 ChatView 发送（只消费一次）。 */
  pendingComposer: { jobId: string; text: string } | null;
  setPendingComposer: (pending: { jobId: string; text: string } | null) => void;
  takePendingComposer: (jobId: string) => string | null;
  /** 回到新建会话页：清空当前会话并收起任务面板。 */
  startNewSession: () => void;
  toggleArchived: () => void;
  setSearch: (value: string) => void;
  setTheme: (theme: Theme) => void;
  openDrawer: (tab?: string) => void;
  openMailbox: () => void;
  closeMailbox: () => void;
  openHelp: () => void;
  closeHelp: () => void;
  focusCandidate: (resumeId: string) => void;
  clearCandidateFocus: () => void;
  openPreview: (name: string) => void;
  closePreview: () => void;
  openKnowledge: () => void;
  closeKnowledge: () => void;
  openSettings: (tab?: string) => void;
  closeSettings: () => void;
  setSettingsTab: (tab: string) => void;
  closeDrawer: () => void;
  setDrawerTab: (tab: string) => void;
}

/** 与旧实现一致：选中会话写进 URL hash（#job=xxx），启动时优先恢复。 */
function hashJobId(): string {
  const match = /#job=([^&]+)/.exec(window.location.hash);
  return match ? decodeURIComponent(match[1]) : '';
}

function writeHashJob(jobId: string): void {
  const next = jobId ? `#job=${encodeURIComponent(jobId)}` : window.location.pathname;
  try {
    window.history.replaceState(null, '', next);
  } catch {
    // 嵌入式环境可能不允许改历史，忽略
  }
}

/**
 * 只放跨屏 UI 状态。服务端数据一律走 TanStack Query，不进这里。
 */
const DEFAULTS_KEY = 'bole.newRunDefaults';

function readDefaults(): { defaultTeamKey: string; defaultPolicyVersionId: string } {
  try {
    const raw = localStorage.getItem(DEFAULTS_KEY);
    const parsed = raw ? JSON.parse(raw) as { defaultTeamKey?: string; defaultPolicyVersionId?: string } : {};
    return { defaultTeamKey: parsed.defaultTeamKey ?? '', defaultPolicyVersionId: parsed.defaultPolicyVersionId ?? '' };
  } catch {
    return { defaultTeamKey: '', defaultPolicyVersionId: '' };
  }
}

function writeDefaults(patch: { defaultTeamKey?: string; defaultPolicyVersionId?: string }): void {
  try {
    localStorage.setItem(DEFAULTS_KEY, JSON.stringify({ ...readDefaults(), ...patch }));
  } catch {
    // 私密模式等场景忽略
  }
}

const MAIL_KEY = 'bole.newRunMail';
const MAIL_DEFAULTS: { mailSource: MailSource; mailboxRange: MailboxRange; mailboxProviderId: string } = {
  mailSource: 'none',
  mailboxRange: { query: '', after: '', maxMessages: 50 },
  mailboxProviderId: '',
};

function readMail(): typeof MAIL_DEFAULTS {
  try {
    const raw = localStorage.getItem(MAIL_KEY);
    const parsed = raw ? JSON.parse(raw) as Partial<typeof MAIL_DEFAULTS> & { mailboxRange?: Partial<MailboxRange> } : {};
    const range: Partial<MailboxRange> = parsed.mailboxRange ?? {};
    return {
      // 旧版本存过的 'upload' 已并入 none；ask 是一次性的提问意图，刷新后不保留
      mailSource: parsed.mailSource === 'mail' ? 'mail' : 'none',
      mailboxRange: {
        query: typeof range.query === 'string' ? range.query : '',
        after: typeof range.after === 'string' ? range.after : '',
        maxMessages: Number.isInteger(range.maxMessages) ? Math.min(200, Math.max(1, Number(range.maxMessages))) : 50,
      },
      mailboxProviderId: typeof parsed.mailboxProviderId === 'string' ? parsed.mailboxProviderId : '',
    };
  } catch {
    return { ...MAIL_DEFAULTS, mailboxRange: { ...MAIL_DEFAULTS.mailboxRange } };
  }
}

function writeMail(patch: Partial<typeof MAIL_DEFAULTS>): void {
  try {
    const current = readMail();
    localStorage.setItem(MAIL_KEY, JSON.stringify({
      ...current,
      ...patch,
      mailboxRange: { ...current.mailboxRange, ...(patch.mailboxRange ?? {}) },
    }));
  } catch {
    // 私密模式等场景忽略
  }
}

export const useUiStore = create<UiState>((set, get) => ({
  activeJobId: hashJobId(),
  showArchived: false,
  search: '',
  theme: currentTheme(),
  drawerOpen: false,
  mailboxOpen: false,
  knowledgeOpen: false,
  previewName: '',
  candidateFocus: '',
  ...readDefaults(),
  ...readMail(),
  helpOpen: false,
  settingsOpen: false,
  settingsTab: 'models',
  drawerTab: 'candidates',
  setActiveJob: (jobId, options) => {
    writeHashJob(jobId);
    set({ activeJobId: jobId, drawerOpen: options?.drawer ?? true, drawerTab: 'candidates' });
  },
  pendingComposer: null,
  setPendingComposer: (pending) => set({ pendingComposer: pending }),
  takePendingComposer: (jobId) => {
    const pending = get().pendingComposer;
    if (!pending || pending.jobId !== jobId) return null;
    set({ pendingComposer: null });
    return pending.text;
  },
  startNewSession: () => {
    writeHashJob('');
    set({ activeJobId: '', drawerOpen: false, previewName: '', drawerTab: 'candidates' });
  },
  toggleArchived: () => set({ showArchived: !get().showArchived }),
  setSearch: (value) => set({ search: value }),
  setTheme: (theme) => {
    applyTheme(theme);
    set({ theme });
  },
  openDrawer: (tab) => set({ drawerOpen: true, drawerTab: tab ?? get().drawerTab }),
  closeDrawer: () => set({ drawerOpen: false }),
  setDrawerTab: (tab) => set({ drawerTab: tab, drawerOpen: true }),
  openMailbox: () => set({ mailboxOpen: true }),
  closeMailbox: () => set({ mailboxOpen: false }),
  openHelp: () => set({ helpOpen: true }),
  closeHelp: () => set({ helpOpen: false }),
  focusCandidate: (resumeId) => set({ candidateFocus: resumeId, drawerOpen: true, drawerTab: 'candidates' }),
  clearCandidateFocus: () => set({ candidateFocus: '' }),
  setDefaultTeamKey: (key) => {
    set({ defaultTeamKey: key });
    writeDefaults({ defaultTeamKey: key });
  },
  setDefaultPolicyVersionId: (id) => {
    set({ defaultPolicyVersionId: id });
    writeDefaults({ defaultPolicyVersionId: id });
  },
  setMailSource: (source) => {
    set({ mailSource: source });
    writeMail({ mailSource: source });
  },
  setMailboxRange: (patch) => {
    const mailboxRange = { ...get().mailboxRange, ...patch };
    if (!Number.isInteger(mailboxRange.maxMessages) || mailboxRange.maxMessages < 1) mailboxRange.maxMessages = 1;
    if (mailboxRange.maxMessages > 200) mailboxRange.maxMessages = 200;
    set({ mailboxRange });
    writeMail({ mailboxRange });
  },
  setMailboxProviderId: (id) => {
    set({ mailboxProviderId: id });
    writeMail({ mailboxProviderId: id });
  },
  openPreview: (name) => set({ previewName: name }),
  closePreview: () => set({ previewName: '' }),
  openKnowledge: () => set({ knowledgeOpen: true }),
  closeKnowledge: () => set({ knowledgeOpen: false }),
  openSettings: (tab) => set({ settingsOpen: true, settingsTab: tab ?? get().settingsTab }),
  closeSettings: () => set({ settingsOpen: false }),
  setSettingsTab: (tab) => set({ settingsTab: tab }),
}));
