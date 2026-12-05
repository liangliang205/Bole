import { useEffect, useRef, useState } from 'react';
import type { ChangeEvent, ReactElement } from 'react';
import { useJobs, jobTitle, formatJobTime, type JobSummary } from '../../api/jobs.ts';
import { IconBook, IconMail, IconMore, IconPlus, IconSearch, IconSettings } from '../../components/icons.tsx';
import { useUiStore } from '../../store/ui.ts';
import { useWidthResizer } from '../../hooks/useWidthResizer.ts';
import { JobMenu, applyJobAction, type JobAction } from './JobMenu.tsx';
import { useQueryClient } from '@tanstack/react-query';

const SIDEBAR_WIDTH_KEY = 'bole.sidebarWidth';
const SIDEBAR_DEFAULT = 286;

function sidebarBounds(): { min: number; max: number } {
  return { min: 220, max: Math.max(260, Math.min(480, window.innerWidth - 560)) };
}

function JobRow({ job, active, onSelect, onMenu }: { job: JobSummary; active: boolean; onSelect: (id: string) => void; onMenu: (job: JobSummary, x: number, y: number) => void }): ReactElement {
  const status = job.activeStatus || 'idle';
  return (
    <div
      className={`job-item ${active ? 'active' : ''} ${job.archived ? 'archived' : ''}`}
      data-job={job.id}
      role="button"
      tabIndex={0}
      onClick={() => onSelect(job.id)}
      onContextMenu={(event) => { event.preventDefault(); onMenu(job, event.clientX, event.clientY); }}
    >
      <div className="job-line">
        <span className={`dot ${status}`} />
        <span className="job-name">{jobTitle(job)}</span>
        <span className="job-time">{formatJobTime(job.createdTs)}</span>
        <button className="job-more" type="button" data-job-menu={job.id} title="会话操作" onClick={(event) => { event.stopPropagation(); const rect = event.currentTarget.getBoundingClientRect(); onMenu(job, rect.right - 8, rect.bottom + 6); }}><IconMore size={15} /></button>
      </div>
      <div className="job-meta">
        {job.seed === 'workspace-chat' ? (
          <span>对话</span>
        ) : (
          <>
            <span>{job.verified ?? 0} 通过</span>
            <span>{job.quarantine ?? 0} 转人工</span>
            {job.failed ? <span>{job.failed} 失败</span> : null}
          </>
        )}
        {job.pinned ? <span className="job-flag">置顶</span> : null}
        {job.archived ? <span className="job-flag">归档</span> : null}
      </div>
    </div>
  );
}

export function Sidebar(): ReactElement {
  const { data: jobs, isLoading } = useJobs();
  const activeJobId = useUiStore((state) => state.activeJobId);
  const startNewSession = useUiStore((state) => state.startNewSession);
  const showArchived = useUiStore((state) => state.showArchived);
  const search = useUiStore((state) => state.search);
  const setSearch = useUiStore((state) => state.setSearch);
  const setActiveJob = useUiStore((state) => state.setActiveJob);
  const toggleArchived = useUiStore((state) => state.toggleArchived);
  const openSettings = useUiStore((state) => state.openSettings);
  const openMailbox = useUiStore((state) => state.openMailbox);
  const openKnowledge = useUiStore((state) => state.openKnowledge);
  const queryClient = useQueryClient();
  const [menu, setMenu] = useState<{ job: JobSummary; x: number; y: number } | null>(null);
  const [toast, setToast] = useState<{ text: string; tone: string } | null>(null);
  const toastTimer = useRef<number | undefined>(undefined);

  const showToast = (text: string, tone = ''): void => {
    setToast({ text, tone });
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 2200);
  };

  const handleAction = async (action: JobAction, job: JobSummary): Promise<void> => {
    const result = await applyJobAction(action, job, showToast);
    await queryClient.invalidateQueries({ queryKey: ['jobs'] });
    if (result.cleared && job.id === activeJobId) setActiveJob('');
  };

  const resizer = useWidthResizer({
    storageKey: SIDEBAR_WIDTH_KEY,
    defaultValue: SIDEBAR_DEFAULT,
    cssVar: '--sidebar-width',
    factor: 1,
    side: 'right',
    bounds: sidebarBounds,
    activityClass: 'is-resizing',
  });

  const source = (jobs ?? []).filter((job) => (showArchived ? job.archived : !job.archived));
  const keyword = search.trim().toLowerCase();
  const visible = keyword
    ? source.filter((job) => `${jobTitle(job)} ${job.requirements ?? ''}`.toLowerCase().includes(keyword))
    : source;
  const count = visible.length;

  // 与旧实现一致：进页面自动选中第一个（未归档）会话。
  // 只在首次加载时选一次——否则用户点「新建筛选会话」清空后会被立刻选回去。
  const autoSelected = useRef(Boolean(activeJobId));
  useEffect(() => {
    if (autoSelected.current || activeJobId || !jobs || jobs.length === 0) return;
    const first = jobs.find((job) => !job.archived);
    if (!first) return;
    autoSelected.current = true;
    setActiveJob(first.id);
  }, [activeJobId, jobs, setActiveJob]);

  const emptyNote = showArchived
    ? '还没有归档会话'
    : (jobs ?? []).length > 0 ? '没有匹配的会话' : '还没有会话，点击上方新建';

  return (
    <>
      <aside className="sidebar">
        <div className="brand">
          <div className="brand-mark">
            <img className="brand-logo brand-logo-light" src="/brand/bole-mark.png" alt="" aria-hidden="true" />
            <img className="brand-logo brand-logo-dark" src="/brand/bole-mark-invert.png" alt="" aria-hidden="true" />
            <span className="brand-text">伯乐<em>BoLe</em></span>
          </div>
          <div className="brand-sub">可验证的多 Agent 招聘筛选</div>
        </div>
        <button className="btn primary block" id="new-run-btn" type="button" onClick={startNewSession}><IconPlus size={15} /><span>新建筛选会话</span></button>
        <div className="search">
          <span className="search-icon"><IconSearch size={14} /></span>
          <input
            id="job-search"
            placeholder="搜索会话（/）"
            autoComplete="off"
            value={search}
            onChange={(event: ChangeEvent<HTMLInputElement>) => setSearch(event.target.value)}
          />
        </div>
        <div className="side-title">
          <span>会话 <span id="job-count" className="muted">{count > 0 ? `${count} 个` : ''}</span></span>
          <button
            className={`link-btn ${showArchived ? 'active' : ''}`}
            id="archived-toggle"
            type="button"
            title={showArchived ? '返回正常会话' : '显示归档会话'}
            onClick={toggleArchived}
          >
            {showArchived ? '返回' : '归档'}
          </button>
        </div>
        <div id="job-list" className="job-list">
          {isLoading ? null : visible.length > 0
            ? visible.map((job) => (
              <JobRow key={job.id} job={job} active={job.id === activeJobId} onSelect={setActiveJob} onMenu={(target, x, y) => setMenu({ job: target, x, y })} />
            ))
            : <div className="empty-note">{emptyNote}</div>}
        </div>
        <div className="side-footer">
          <button className="btn ghost block" id="open-mailbox" onClick={() => openMailbox()}><IconMail size={15} /><span>招聘邮箱</span></button>
          <button className="btn ghost block" id="open-knowledge" onClick={() => openKnowledge()}><IconBook size={15} /><span>知识库</span></button>
          <button className="btn ghost block" id="open-settings" onClick={() => openSettings()}><IconSettings size={15} /><span>设置</span></button>
        </div>
      </aside>
      {menu ? (
        <JobMenu
          job={menu.job}
          x={menu.x}
          y={menu.y}
          onClose={() => setMenu(null)}
          onChanged={handleAction}
        />
      ) : null}
      <div id="toast" className={`toast${toast ? '' : ' hidden'} ${toast?.tone ?? ''}`}>{toast?.text ?? ''}</div>
      <div
        className="sidebar-resizer"
        id="sidebar-resizer"
        role="separator"
        aria-orientation="vertical"
        tabIndex={0}
        title="拖拽调整侧栏宽度"
        {...resizer}
      />
    </>
  );
}
