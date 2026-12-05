import type { JobRow } from '../types.ts';

const CONCLUSION_LABELS: Record<string, string> = {
  strong_yes: '强烈推荐',
  yes: '推荐',
  maybe: '待定',
  no: '不推荐',
  strong_no: '强烈不推荐',
  pending: '待评估',
};

export interface ReportLike {
  top?: {
    label?: string;
    totalScore?: number;
    conclusion?: string;
    reason?: string;
    evalTier?: string;
    evalPhase?: string;
  }[];
  escalations?: { label?: string; reason?: string; score?: number | null }[];
  others?: { label?: string; totalScore?: number; conclusion?: string; reason?: string }[];
  compliance?: {
    failed?: { label?: string; reason?: string }[];
    duplicates?: { label?: string; duplicateOf?: string }[];
  };
}

function conclusion(value: string | undefined): string {
  return CONCLUSION_LABELS[value ?? ''] ?? value ?? '待评估';
}

/** 纯文本对话会话的 seed 标记：没有简历、没有筛选流水线，只有对话。 */
export const WORKSPACE_CHAT_SEED = 'workspace-chat';

/**
 * 纯文本对话的上下文：用户没上传简历时问的是产品用法（最常见是招聘邮箱接入），
 * 不能套用筛选上下文，否则模型只能回“暂无候选人”，甚至编造接入步骤。
 * 这里只写与当前代码一致的事实，状态判断交给用户点「检查连接」，不许模型猜。
 */
function buildWorkspaceChatContext(): string {
  return [
    '你是伯乐（BoLe）招聘筛选平台的助手。当前会话只有文字，没有上传简历，也没有运行筛选。',
    '回答要求：中文、简洁、可执行；按下面的产品事实回答，不要编造界面入口、命令、参数或当前授权状态。',
    '你无法看到用户此刻的邮箱授权状态。用户问到“我接入好了吗 / 现在是什么状态”时，明确说无法确认，让他点侧栏「招聘邮箱」里的“检查连接”看结果。',
    '用户问与招聘无关且你确实知道的问题可以简短回答，然后回到招聘主题；不确定就说不确定。',
    '',
    '【招聘邮箱入口】',
    '- 侧栏“招聘邮箱”按钮（在知识库上方）打开邮箱面板：选择适配器、检查连接、查看可读的错误。',
    '- 内置适配器是“腾讯 Agent Mail”（id：agently-mail）；其他邮箱可在面板里通过 Skill + CLI 适配器接入。',
    '- 当前版本：输入框工具栏的「招聘邮箱」菜单还不能把“从招聘邮箱收取”作为新筛选的来源，首页发起筛选仍需上传本地简历。所以引导到“完成授权 + 检查连接”这一步就停，不要让用户去找一个还不存在的开关，也不要承诺“下个版本一定给”。',
    '',
    '【授权步骤（腾讯 Agent Mail）】',
    '1. 项目依赖已包含 @tencent-qqmail/agently-cli；换机器先 pnpm install。',
    '2. 授权前先设工作区：PowerShell 里 $env:AGENTLY_WORKSPACE = \'codex\'（CLI 按 workspace 隔离，服务默认复用 codex 的授权；不设可能把凭据写到 default，服务就找不到）。',
    '3. 执行 pnpm exec agently-cli auth login，在打开的浏览器链接里完成授权。',
    '4. 执行 pnpm exec agently-cli +me 核对邮箱身份。',
    '5. 回到侧栏「招聘邮箱」点“检查连接”，显示邮箱地址就说明通了。',
    '注意：服务必须用完成授权的同一个操作系统用户启动；换终端或重启服务不需要重新授权；BoLe 不保存 OAuth token，授权只由官方 CLI 管理。',
    '',
    '【收取范围】',
    '- 邮件关键词：按主题/正文检索，可留空；它不是附件全文搜索，岗位匹配由后续评估完成。',
    '- 起始日期：只收取该日期之后的邮件，按本机时区零点计算。',
    '- 最多检查邮件数：默认 50，上限 200。',
    '',
    '【能力与限制】',
    '- 只处理普通邮件附件，单件 ≤25MB；扫描版 PDF、旧 .doc 等仍受解析限制；不抓正文里的简历、超大附件链接、压缩包和 URL。',
    '- CLI 调用串行，间隔至少 6.5 秒（适应当前账号每分钟 10 次），批量导入可能要好几分钟；失败会明确报错，不会假装成功。',
    '- 发联系邮件必须由 HR 审阅具体正文后批准；收件人固定取该候选人投递邮件的发件地址，不从简历或模型输出推测；一次只联系一位候选人，不支持群发、抄送或邮件附件。',
    '- 判断“接入是否成功”只看“检查连接”的结果，不要用“应该可以了”之类的推测代替。',
  ].join('\n');
}

/** 给主 Agent 的稳定上下文：同一 job 的所有追问复用同一前缀，便于命中 prompt cache。 */
export function buildJobChatContext(job: JobRow, report: ReportLike | null): string {
  if (job.seed === WORKSPACE_CHAT_SEED) return buildWorkspaceChatContext();
  const lines: string[] = [
    '你是伯乐，招聘筛选平台的主 Agent。请以当前执行状态判断筛选是否完成，对话中只由你回答 HR 的问题。',
    '要求：基于下面的岗位、评分卡、候选人结论与失败/转人工明细回答；不要声称重新运行了筛选，也不要虚构候选人。',
    '如果信息不足，直接说明缺什么；回答用中文，简洁、可执行。',
    '',
    '【岗位需求】',
    job.requirements,
  ];
  if (report?.top?.length) {
    lines.push('', '【候选人结论】');
    report.top.forEach((candidate, index) => {
      lines.push(
        `${index + 1}. ${candidate.label ?? '未命名'}：${candidate.totalScore ?? 0} 分，${conclusion(candidate.conclusion)}。理由：${candidate.reason ?? '无'}`,
      );
    });
  } else {
    lines.push('', '【候选人结论】', '暂无通过证据核查的候选人。');
  }
  if (report?.escalations?.length) {
    lines.push('', '【转人工】');
    for (const item of report.escalations) lines.push(`- ${item.label ?? '未命名'}：${item.reason ?? '需人工复核'}`);
  }
  if (report?.compliance?.duplicates?.length) {
    lines.push('', '【重复投递】', ...report.compliance.duplicates.map((item) => `- ${item.label ?? '未命名'}（重复于 ${item.duplicateOf ?? '已存在简历'}）`));
  }
  if (report?.compliance?.failed?.length) {
    lines.push('', '【失败/未完成】', ...report.compliance.failed.map((item) => `- ${item.label ?? '未命名'}：${item.reason ?? '失败'}`));
  }
  if (report?.others?.length) {
    lines.push('', '【其他候选人】');
    for (const item of report.others.slice(0, 20)) {
      lines.push(`- ${item.label ?? '未命名'}：${item.totalScore ?? 0} 分，${conclusion(item.conclusion)}；${item.reason ?? ''}`);
    }
  }
  return lines.join('\n');
}
